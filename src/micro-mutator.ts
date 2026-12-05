import { readFileSync } from "node:fs"
import ts from "typescript"
import type { LineRange } from "./diff-scope.js"

export interface GeneratedMutant {
  id: string
  relPath: string
  line: number
  mutator: string
  diff: string
  mutatedSource: string
}

const BINARY_OP_MUTATIONS = new Map<ts.SyntaxKind, Array<{ kind: string; token: string; mutator: string }>>([
  [ts.SyntaxKind.LessThanToken, [{ kind: "<=", token: "<=", mutator: "RelationalOperator" }]],
  [ts.SyntaxKind.LessThanEqualsToken, [{ kind: "<", token: "<", mutator: "RelationalOperator" }]],
  [ts.SyntaxKind.GreaterThanToken, [{ kind: ">=", token: ">=", mutator: "RelationalOperator" }]],
  [ts.SyntaxKind.GreaterThanEqualsToken, [{ kind: ">", token: ">", mutator: "RelationalOperator" }]],
  [ts.SyntaxKind.EqualsEqualsEqualsToken, [{ kind: "!==", token: "!==", mutator: "EqualityOperator" }]],
  [ts.SyntaxKind.ExclamationEqualsEqualsToken, [{ kind: "===", token: "===", mutator: "EqualityOperator" }]],
  [ts.SyntaxKind.EqualsEqualsToken, [{ kind: "!=", token: "!=", mutator: "EqualityOperator" }]],
  [ts.SyntaxKind.ExclamationEqualsToken, [{ kind: "==", token: "==", mutator: "EqualityOperator" }]],
  [ts.SyntaxKind.AmpersandAmpersandToken, [{ kind: "||", token: "||", mutator: "LogicalOperator" }]],
  [ts.SyntaxKind.BarBarToken, [{ kind: "&&", token: "&&", mutator: "LogicalOperator" }]],
  [ts.SyntaxKind.PlusToken, [{ kind: "-", token: "-", mutator: "ArithmeticOperator" }]],
  [ts.SyntaxKind.MinusToken, [{ kind: "+", token: "+", mutator: "ArithmeticOperator" }]],
  [ts.SyntaxKind.AsteriskToken, [{ kind: "/", token: "/", mutator: "ArithmeticOperator" }]],
  [ts.SyntaxKind.SlashToken, [{ kind: "*", token: "*", mutator: "ArithmeticOperator" }]],
])

function inRanges(line: number, ranges: LineRange[]): boolean {
  return ranges.some((r) => line >= r.start && line <= r.end)
}

function isInsideClassNameOrStyleHelper(node: ts.Node, sf: ts.SourceFile): boolean {
  let curr: ts.Node | undefined = node
  while (curr) {
    if (ts.isJsxAttribute(curr) && ts.isIdentifier(curr.name)) {
      const attrName = curr.name.text
      if (attrName === "className" || attrName === "style") {
        return true
      }
    }
    if (ts.isCallExpression(curr) && ts.isIdentifier(curr.expression)) {
      const fn = curr.expression.text
      if (fn === "cn" || fn === "clsx" || fn === "twMerge") {
        // Skip plain string literals inside class helpers, while keeping conditional expressions (&&, ?:) mutable
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return true
      }
    }
    curr = curr.parent
  }
  void sf
  return false
}

/**
 * Generates single-point mutants strictly within `lineRanges` using TypeScript AST offsets.
 * For `.tsx` files, skips `className`/`style` JSX attributes so deep mutation tests logic rather than CSS strings.
 */
export function generateAstMutants(
  absPath: string,
  relPath: string,
  lineRanges: LineRange[],
  maxMutants = 40
): GeneratedMutant[] {
  const source = readFileSync(absPath, "utf8")
  const sf = ts.createSourceFile(absPath, source, ts.ScriptTarget.Latest, true)
  const isTsx = /\.tsx$/i.test(relPath)
  const mutants: GeneratedMutant[] = []
  let idx = 0

  function pushMutant(start: number, end: number, replacement: string, mutator: string) {
    if (mutants.length >= maxMutants) return
    const line = sf.getLineAndCharacterOfPosition(start).line + 1
    if (!inRanges(line, lineRanges)) return
    const original = source.slice(start, end)
    if (original === replacement) return
    idx++
    mutants.push({
      id: `m-${idx}`,
      relPath,
      line,
      mutator,
      diff: `- ${original.trim()} | + ${replacement.trim()}`.slice(0, 120),
      mutatedSource: source.slice(0, start) + replacement + source.slice(end),
    })
  }

  function visit(node: ts.Node) {
    if (mutants.length >= maxMutants) return
    if (isTsx && isInsideClassNameOrStyleHelper(node, sf)) {
      return
    }

    if (ts.isBinaryExpression(node)) {
      const candidates = BINARY_OP_MUTATIONS.get(node.operatorToken.kind)
      if (candidates) {
        for (const c of candidates) {
          pushMutant(node.operatorToken.getStart(sf), node.operatorToken.getEnd(), c.token, c.mutator)
        }
      }
    } else if (node.kind === ts.SyntaxKind.TrueKeyword) {
      pushMutant(node.getStart(sf), node.getEnd(), "false", "BooleanLiteral")
    } else if (node.kind === ts.SyntaxKind.FalseKeyword) {
      pushMutant(node.getStart(sf), node.getEnd(), "true", "BooleanLiteral")
    } else if (ts.isIfStatement(node)) {
      const condText = node.expression.getText(sf)
      pushMutant(
        node.expression.getStart(sf),
        node.expression.getEnd(),
        `!(${condText})`,
        "ConditionalExpression"
      )
    } else if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
      pushMutant(node.getStart(sf), node.getEnd(), node.operand.getText(sf), "UnaryOperator")
    } else if (ts.isReturnStatement(node) && node.expression) {
      // Only mutate returns inside a branch (early return) or non-void expression
      if (ts.isBlock(node.parent) && ts.isIfStatement(node.parent.parent)) {
        pushMutant(node.getStart(sf), node.getEnd(), "/* mutant: deleted return */", "DeletedReturn")
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(sf)
  return mutants
}

/**
 * Finds the line range `[start, end]` of an exported declaration in a TypeScript file.
 */
export function findExportLineRange(absPath: string, exportName: string): LineRange | null {
  const source = readFileSync(absPath, "utf8")
  const sf = ts.createSourceFile(absPath, source, ts.ScriptTarget.Latest, true)

  for (const stmt of sf.statements) {
    const start = sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line + 1
    const end = sf.getLineAndCharacterOfPosition(stmt.getEnd()).line + 1
    if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === exportName) {
      return { start, end }
    }
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.name.text === exportName) {
          return { start, end }
        }
      }
    }
  }
  return null
}
