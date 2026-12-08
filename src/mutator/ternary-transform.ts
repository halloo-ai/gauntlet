import ts from "typescript"
import type { LineRange } from "../diff-scope.js"

export interface TernaryMutantDescriptor {
  id: number
  relPath: string
  line: number
  mutator: string
  original: string
  replacement: string
  diff: string
}

export interface TernaryInstrumentResult {
  code: string
  mutants: TernaryMutantDescriptor[]
  loopsGuarded: number
}

const BINARY_MUTATIONS = new Map<ts.SyntaxKind, { op: string; mutator: string }>([
  [ts.SyntaxKind.LessThanToken, { op: "<=", mutator: "RelationalOperator" }],
  [ts.SyntaxKind.LessThanEqualsToken, { op: "<", mutator: "RelationalOperator" }],
  [ts.SyntaxKind.GreaterThanToken, { op: ">=", mutator: "RelationalOperator" }],
  [ts.SyntaxKind.GreaterThanEqualsToken, { op: ">", mutator: "RelationalOperator" }],
  [ts.SyntaxKind.EqualsEqualsEqualsToken, { op: "!==", mutator: "EqualityOperator" }],
  [ts.SyntaxKind.ExclamationEqualsEqualsToken, { op: "===", mutator: "EqualityOperator" }],
  [ts.SyntaxKind.EqualsEqualsToken, { op: "!=", mutator: "EqualityOperator" }],
  [ts.SyntaxKind.ExclamationEqualsToken, { op: "==", mutator: "EqualityOperator" }],
  [ts.SyntaxKind.AmpersandAmpersandToken, { op: "||", mutator: "LogicalOperator" }],
  [ts.SyntaxKind.BarBarToken, { op: "&&", mutator: "LogicalOperator" }],
  [ts.SyntaxKind.PlusToken, { op: "-", mutator: "ArithmeticOperator" }],
  [ts.SyntaxKind.MinusToken, { op: "+", mutator: "ArithmeticOperator" }],
  [ts.SyntaxKind.AsteriskToken, { op: "/", mutator: "ArithmeticOperator" }],
  [ts.SyntaxKind.SlashToken, { op: "*", mutator: "ArithmeticOperator" }],
])

function inRanges(line: number, ranges: LineRange[]): boolean {
  return ranges.some((r) => line >= r.start && line <= r.end)
}

function isInsideStyleOrClassHelper(node: ts.Node): boolean {
  let curr: ts.Node | undefined = node
  while (curr) {
    if (ts.isJsxAttribute(curr) && ts.isIdentifier(curr.name)) {
      if (curr.name.text === "className" || curr.name.text === "style") return true
    }
    if (ts.isCallExpression(curr) && ts.isIdentifier(curr.expression)) {
      const fn = curr.expression.text
      if ((fn === "cn" || fn === "clsx" || fn === "twMerge") && ts.isStringLiteral(node)) {
        return true
      }
    }
    curr = curr.parent
  }
  return false
}

function isLoopStatement(node: ts.Node): node is ts.IterationStatement {
  return (
    ts.isForStatement(node) ||
    ts.isWhileStatement(node) ||
    ts.isDoStatement(node) ||
    ts.isForInStatement(node) ||
    ts.isForOfStatement(node)
  )
}

interface TextEdit {
  start: number
  end: number
  text: string
  priority: number
}

/**
 * Instruments a TypeScript/TSX source file in memory with **inline ternary mutant switches**:
 *   `((globalThis as any).__GM === id ? (mutatedExpr) : (originalExpr))`
 *
 * Key safety guarantees:
 * 1. Preserves JS short-circuit evaluation (`a && a.b` never evaluates `a.b` when `a` is nullish).
 * 2. Injects a loop-iteration cap (`__GAUNTLET_LOOP_LIMIT__`) into any loop enclosing a mutant so
 *    infinite-loop mutants terminate cleanly in <1ms without hanging workers.
 * 3. Strictly scoped to `lineRanges` (changed hunks only) and capped at `maxMutants`.
 */
export function instrumentTernaryMutants(
  source: string,
  relPath: string,
  lineRanges: LineRange[],
  opts: { maxMutants?: number; maxLoopIterations?: number; startId?: number } = {}
): TernaryInstrumentResult {
  const maxMutants = opts.maxMutants ?? 25
  const maxLoopIterations = opts.maxLoopIterations ?? 10_000
  const isTsx = /\.tsx$/i.test(relPath)
  const sf = ts.createSourceFile(
    relPath,
    source,
    ts.ScriptTarget.Latest,
    true,
    isTsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  )

  const mutants: TernaryMutantDescriptor[] = []
  const edits: TextEdit[] = []
  const occupiedSpans: Array<{ start: number; end: number }> = []
  const loopsToGuard = new Set<ts.IterationStatement>()
  let nextId = opts.startId ?? 1

  function overlapsOccupied(start: number, end: number): boolean {
    return occupiedSpans.some((s) => start < s.end && end > s.start)
  }

  function markEnclosingLoops(node: ts.Node) {
    let curr: ts.Node | undefined = node.parent
    while (curr) {
      if (isLoopStatement(curr)) {
        loopsToGuard.add(curr)
      }
      curr = curr.parent
    }
  }

  function tryRegisterMutant(
    node: ts.Node,
    mutatedExpr: string,
    mutator: string,
    diffLabel: string
  ): boolean {
    if (mutants.length >= maxMutants) return false
    const start = node.getStart(sf)
    const end = node.getEnd()
    if (overlapsOccupied(start, end)) return false

    const line = sf.getLineAndCharacterOfPosition(start).line + 1
    if (!inRanges(line, lineRanges)) return false
    if (isTsx && isInsideStyleOrClassHelper(node)) return false

    const originalExpr = source.slice(start, end)
    if (originalExpr === mutatedExpr) return false

    const id = nextId++
    occupiedSpans.push({ start, end })
    markEnclosingLoops(node)

    mutants.push({
      id,
      relPath,
      line,
      mutator,
      original: originalExpr,
      replacement: mutatedExpr,
      diff: diffLabel,
    })

    // Inline ternary preserves JS short-circuit semantics
    edits.push({
      start,
      end,
      text: `((globalThis as any).__GM === ${id} ? (${mutatedExpr}) : (${originalExpr}))`,
      priority: 1,
    })
    return true
  }

  function visit(node: ts.Node) {
    if (mutants.length >= maxMutants) return

    // Skip type-only nodes completely
    if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
      return
    }

    if (ts.isBinaryExpression(node)) {
      const mut = BINARY_MUTATIONS.get(node.operatorToken.kind)
      if (mut) {
        const leftText = source.slice(node.left.getStart(sf), node.left.getEnd())
        const rightText = source.slice(node.right.getStart(sf), node.right.getEnd())
        const origOp = node.operatorToken.getText(sf)
        // Skip string concatenation `+` when either side is a string/template literal
        if (
          node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
          (ts.isStringLiteral(node.left) ||
            ts.isStringLiteral(node.right) ||
            ts.isTemplateExpression(node.left) ||
            ts.isTemplateExpression(node.right) ||
            ts.isNoSubstitutionTemplateLiteral(node.left) ||
            ts.isNoSubstitutionTemplateLiteral(node.right))
        ) {
          ts.forEachChild(node, visit)
          return
        }
        const mutatedExpr = `${leftText} ${mut.op} ${rightText}`
        if (tryRegisterMutant(node, mutatedExpr, mut.mutator, `${origOp} -> ${mut.op}`)) {
          // Do not recurse inside an already-wrapped expression to avoid nested overlapping edits
          return
        }
      }
    } else if (
      node.kind === ts.SyntaxKind.TrueKeyword ||
      node.kind === ts.SyntaxKind.FalseKeyword
    ) {
      const orig = node.kind === ts.SyntaxKind.TrueKeyword ? "true" : "false"
      const repl = orig === "true" ? "false" : "true"
      tryRegisterMutant(node, repl, "BooleanLiteral", `${orig} -> ${repl}`)
      return
    } else if (
      ts.isPrefixUnaryExpression(node) &&
      node.operator === ts.SyntaxKind.ExclamationToken
    ) {
      const operand = source.slice(node.operand.getStart(sf), node.operand.getEnd())
      if (tryRegisterMutant(node, operand, "UnaryNegation", `!x -> x`)) {
        return
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(sf)

  if (mutants.length === 0) {
    return { code: source, mutants: [], loopsGuarded: 0 }
  }

  // Inject loop-iteration guards into every loop enclosing a mutant
  let loopIdx = 0
  for (const loop of loopsToGuard) {
    loopIdx++
    const counterVar = `__gl_${loopIdx}`
    const loopStart = loop.getStart(sf)
    const stmt = loop.statement
    const guardStmt = `if (++${counterVar} > ${maxLoopIterations}) throw new Error("__GAUNTLET_LOOP_LIMIT__");`

    // Declare counter right before the loop
    edits.push({
      start: loopStart,
      end: loopStart,
      text: `let ${counterVar} = 0;\n`,
      priority: 2,
    })

    if (ts.isBlock(stmt)) {
      const openBracePos = stmt.getStart(sf) + 1
      edits.push({
        start: openBracePos,
        end: openBracePos,
        text: ` ${guardStmt} `,
        priority: 0,
      })
    } else {
      const bodyStart = stmt.getStart(sf)
      const bodyEnd = stmt.getEnd()
      // Only wrap non-block loop bodies if no mutant edit overlaps the body boundary
      if (!overlapsOccupied(bodyStart, bodyStart) && !overlapsOccupied(bodyEnd, bodyEnd)) {
        edits.push({
          start: bodyStart,
          end: bodyStart,
          text: `{ ${guardStmt} `,
          priority: 0,
        })
        edits.push({
          start: bodyEnd,
          end: bodyEnd,
          text: ` }`,
          priority: 0,
        })
      }
    }
  }

  // Apply edits from end to start so offsets stay exact
  edits.sort((a, b) => {
    if (b.start !== a.start) return b.start - a.start
    if (b.end !== a.end) return b.end - a.end
    return b.priority - a.priority
  })

  let out = source
  for (const edit of edits) {
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end)
  }

  return {
    code: out,
    mutants,
    loopsGuarded: loopsToGuard.size,
  }
}
