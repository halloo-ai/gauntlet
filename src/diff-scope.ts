import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import ts from "typescript"
import { resolveContractTargets, type ContractTargetBinding } from "./contract-ast.js"

export interface LineRange {
  start: number
  end: number
}

export interface ChangedFileHunks {
  relPath: string
  ranges: LineRange[]
}

export interface ScopedExportSymbol {
  relPath: string
  exportName: string
  startLine: number
  endLine: number
  viaHelper?: string
}

export interface DirectCaller {
  relPath: string
  callerName: string
  callsExport: string
  targetRelPath: string
  line: number
}

export interface DiffScopeResult {
  baseRef: string
  changedFiles: ChangedFileHunks[]
  changedExports: ScopedExportSymbol[]
  directCallers: DirectCaller[]
  changedRouteFiles: string[]
  matchedContracts: Array<{
    contractRelPath: string
    bindings: ContractTargetBinding[]
  }>
  uncoveredExports: string[]
  lockFilesInDiff: string[]
}

export function parseUnifiedDiffHunks(diffText: string): ChangedFileHunks[] {
  const files = new Map<string, LineRange[]>()
  let currentFile: string | null = null

  for (const line of diffText.split("\n")) {
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice(6).trim()
      if (!files.has(currentFile)) files.set(currentFile, [])
      continue
    }
    if (line.startsWith("+++ /dev/null")) {
      currentFile = null
      continue
    }
    if (line.startsWith("@@ ") && currentFile) {
      // @@ -oldStart,oldCount +newStart,newCount @@
      const match = line.match(/\+(\d+)(?:,(\d+))?/)
      if (!match) continue
      const start = Number(match[1])
      const count = match[2] !== undefined ? Number(match[2]) : 1
      const end = count <= 1 ? start : start + count - 1
      if (start > 0) {
        files.get(currentFile)!.push({ start: Math.max(1, start), end: Math.max(start, end) })
      }
    }
  }

  return Array.from(files.entries()).map(([relPath, ranges]) => ({ relPath, ranges }))
}

export function collectGitDiff(repoRoot: string, baseRef = "HEAD"): {
  hunks: ChangedFileHunks[]
  lockFilesInDiff: string[]
} {
  let diffText = ""
  try {
    diffText = execFileSync("git", ["diff", "--unified=0", baseRef], {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
    })
  } catch {
    // fallback if baseRef does not exist yet
    diffText = ""
  }

  const hunks = parseUnifiedDiffHunks(diffText)
  const seen = new Set(hunks.map((h) => h.relPath))

  // Also include untracked TS/TSX files and lockfiles
  let untracked: string[] = []
  try {
    const rawUntracked = execFileSync(
      "git",
      ["ls-files", "--others", "--exclude-standard"],
      { cwd: repoRoot, encoding: "utf8" }
    )
    untracked = rawUntracked.split("\n").map((s) => s.trim()).filter(Boolean)
  } catch {
    untracked = []
  }

  for (const relPath of untracked) {
    if (seen.has(relPath)) continue
    if (!/\.(ts|tsx)$/.test(relPath)) continue
    const abs = path.join(repoRoot, relPath)
    if (!existsSync(abs)) continue
    const lineCount = Math.max(1, readFileSync(abs, "utf8").split("\n").length)
    hunks.push({ relPath, ranges: [{ start: 1, end: lineCount }] })
    seen.add(relPath)
  }

  const lockFilesInDiff = [
    ...hunks.map((h) => h.relPath),
    ...untracked,
  ].filter((p) => p.startsWith(".gauntlet/locks/") && p.endsWith(".lock.json"))

  return { hunks, lockFilesInDiff: [...new Set(lockFilesInDiff)] }
}

function isExportedDeclaration(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false
  const mods = ts.getModifiers(node)
  return Boolean(mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))
}

interface TopLevelDecl {
  name: string
  exported: boolean
  startLine: number
  endLine: number
  node: ts.Node
}

function getTopLevelDecls(sf: ts.SourceFile): TopLevelDecl[] {
  const decls: TopLevelDecl[] = []
  const exportedNames = new Set<string>()

  // Collect `export { foo, bar }` statements
  for (const stmt of sf.statements) {
    if (ts.isExportDeclaration(stmt) && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const el of stmt.exportClause.elements) {
        exportedNames.add((el.propertyName ?? el.name).text)
      }
    } else if (ts.isExportAssignment(stmt) && ts.isIdentifier(stmt.expression)) {
      exportedNames.add(stmt.expression.text)
    }
  }

  for (const stmt of sf.statements) {
    const startLine = sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line + 1
    const endLine = sf.getLineAndCharacterOfPosition(stmt.getEnd()).line + 1

    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      decls.push({
        name: stmt.name.text,
        exported: isExportedDeclaration(stmt) || exportedNames.has(stmt.name.text),
        startLine,
        endLine,
        node: stmt,
      })
    } else if (ts.isVariableStatement(stmt)) {
      const stmtExported = isExportedDeclaration(stmt)
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer) {
          decls.push({
            name: decl.name.text,
            exported: stmtExported || exportedNames.has(decl.name.text),
            startLine,
            endLine,
            node: decl,
          })
        }
      }
    } else if (ts.isClassDeclaration(stmt) && stmt.name) {
      decls.push({
        name: stmt.name.text,
        exported: isExportedDeclaration(stmt) || exportedNames.has(stmt.name.text),
        startLine,
        endLine,
        node: stmt,
      })
    }
  }

  return decls
}

function collectCallsInsideNode(node: ts.Node): Set<string> {
  const calls = new Set<string>()
  function visit(n: ts.Node) {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      calls.add(n.expression.text)
    }
    ts.forEachChild(n, visit)
  }
  visit(node)
  return calls
}

function rangesOverlap(a: LineRange, b: LineRange): boolean {
  return a.start <= b.end && b.start <= a.end
}

export function discoverContractFiles(repoRoot: string): string[] {
  const dir = path.join(repoRoot, "contracts")
  if (!existsSync(dir)) return []
  const out: string[] = []
  function walk(d: string) {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.contract\.[cm]?[jt]sx?$/.test(entry.name)) {
        out.push(path.relative(repoRoot, full).split(path.sep).join("/"))
      }
    }
  }
  walk(dir)
  return out.sort()
}

function loadProgramForProject(repoRoot: string, projectDirRel: string, extraFiles: string[]): ts.Program {
  const projectRoot = projectDirRel ? path.join(repoRoot, projectDirRel) : repoRoot
  const tsconfigPath = path.join(projectRoot, "tsconfig.json")
  const configFile = existsSync(tsconfigPath)
    ? ts.readConfigFile(tsconfigPath, ts.sys.readFile)
    : { config: {} }
  const parsed = ts.parseJsonConfigFileContent(configFile.config ?? {}, ts.sys, projectRoot)
  const rootNames = [...new Set([...parsed.fileNames, ...extraFiles])]
  return ts.createProgram(rootNames, {
    ...parsed.options,
    noEmit: true,
    skipLibCheck: true,
  })
}

/**
 * Maps git diff hunks to changed exported functions, traces intra-file helpers to their
 * enclosing exported callers, finds direct cross-file callers, and matches contracts.
 */
export function scopeDiffToContracts(repoRoot: string, baseRef = "HEAD"): DiffScopeResult {
  const { hunks, lockFilesInDiff } = collectGitDiff(repoRoot, baseRef)
  const tsHunks = hunks.filter(
    (h) =>
      /\.(ts|tsx)$/.test(h.relPath) &&
      !h.relPath.endsWith(".test.ts") &&
      !h.relPath.endsWith(".test.tsx") &&
      !h.relPath.startsWith("gauntlet/") &&
      !h.relPath.startsWith("contracts/") &&
      !h.relPath.startsWith(".gauntlet/")
  )

  const changedRouteFiles = tsHunks
    .map((h) => h.relPath)
    .filter((p) => /^src\/app\/api\/.*\/route\.ts$/.test(p))

  const changedExports: ScopedExportSymbol[] = []
  const directCallers: DirectCaller[] = []

  // Auto-discover sub-packages with their own tsconfig.json
  const subProjects = new Set<string>()
  for (const entry of readdirSync(repoRoot, { withFileTypes: true })) {
    if (entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules" && entry.name !== "dist") {
      if (existsSync(path.join(repoRoot, entry.name, "tsconfig.json"))) {
        subProjects.add(entry.name)
      }
    }
  }

  const byProject = new Map<string, ChangedFileHunks[]>()
  for (const hunk of tsHunks) {
    const topDir = hunk.relPath.split("/")[0] ?? ""
    const project = subProjects.has(topDir) ? topDir : ""
    if (!byProject.has(project)) byProject.set(project, [])
    byProject.get(project)!.push(hunk)
  }

  for (const [projectRel, projectHunks] of byProject.entries()) {
    const absHunkFiles = projectHunks
      .map((h) => path.join(repoRoot, h.relPath))
      .filter((p) => existsSync(p))
    if (absHunkFiles.length === 0) continue

    const program = loadProgramForProject(repoRoot, projectRel, absHunkFiles)
    const checker = program.getTypeChecker()
    const changedExportSymbols = new Map<ts.Symbol, ScopedExportSymbol>()

    for (const hunk of projectHunks) {
      const absFile = path.join(repoRoot, hunk.relPath)
      const sf = program.getSourceFile(absFile)
      if (!sf) continue

      const decls = getTopLevelDecls(sf)
      const directlyChanged = new Set<string>()
      for (const decl of decls) {
        if (hunk.ranges.some((r) => rangesOverlap(r, { start: decl.startLine, end: decl.endLine }))) {
          directlyChanged.add(decl.name)
        }
      }

      // Trace private helper changes upward within the same file
      const queue = [...directlyChanged]
      const visited = new Set<string>(queue)
      const helperOrigin = new Map<string, string>()

      while (queue.length > 0) {
        const current = queue.shift()!
        const currentDecl = decls.find((d) => d.name === current)
        if (currentDecl?.exported) {
          const item: ScopedExportSymbol = {
            relPath: hunk.relPath,
            exportName: currentDecl.name,
            startLine: currentDecl.startLine,
            endLine: currentDecl.endLine,
            ...(helperOrigin.has(current) ? { viaHelper: helperOrigin.get(current) } : {}),
          }
          if (!changedExports.some((e) => e.relPath === item.relPath && e.exportName === item.exportName)) {
            changedExports.push(item)
          }
          const modSym = checker.getSymbolAtLocation(sf)
          const expSym = modSym ? checker.getExportsOfModule(modSym).find((s) => s.getName() === currentDecl.name) : undefined
          if (expSym) changedExportSymbols.set(expSym, item)
        }

        for (const candidate of decls) {
          if (visited.has(candidate.name)) continue
          const calls = collectCallsInsideNode(candidate.node)
          if (calls.has(current)) {
            visited.add(candidate.name)
            helperOrigin.set(candidate.name, helperOrigin.get(current) ?? current)
            queue.push(candidate.name)
          }
        }
      }
    }

    // Find direct cross-file callers of changed exports
    if (changedExportSymbols.size > 0) {
      for (const sf of program.getSourceFiles()) {
        if (sf.isDeclarationFile) continue
        const sfRel = path.relative(repoRoot, sf.fileName).split(path.sep).join("/")
        if (sfRel.includes("node_modules") || sfRel.endsWith(".test.ts") || sfRel.endsWith(".test.tsx")) continue

        const decls = getTopLevelDecls(sf)
        for (const decl of decls) {
          const visitCalls = (node: ts.Node) => {
            if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
              const sym = checker.getSymbolAtLocation(node.expression)
              const aliased = sym && (sym.flags & ts.SymbolFlags.Alias) ? checker.getAliasedSymbol(sym) : sym
              const targetInfo = (sym && changedExportSymbols.get(sym)) || (aliased && changedExportSymbols.get(aliased))
              if (targetInfo && sfRel !== targetInfo.relPath) {
                const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
                directCallers.push({
                  relPath: sfRel,
                  callerName: decl.name,
                  callsExport: targetInfo.exportName,
                  targetRelPath: targetInfo.relPath,
                  line,
                })
              }
            }
            ts.forEachChild(node, visitCalls)
          }
          visitCalls(decl.node)
        }
      }
    }
  }

  // Match against discovered contract files
  const contractFiles = discoverContractFiles(repoRoot)
  const matchedContracts: Array<{ contractRelPath: string; bindings: ContractTargetBinding[] }> = []
  const coveredKeys = new Set<string>()

  const affectedTargetKeys = new Set<string>([
    ...changedExports.map((e) => `${e.relPath}::${e.exportName}`),
    ...directCallers.map((c) => `${c.relPath}::${c.callerName}`),
  ])
  const changedRelPaths = new Set(tsHunks.map((h) => h.relPath))
  const allDiffRelPaths = new Set(hunks.map((h) => h.relPath))

  for (const contractRelPath of contractFiles) {
    const bindings = resolveContractTargets(repoRoot, contractRelPath)
    for (const b of bindings) {
      coveredKeys.add(`${b.targetRelPath}::${b.exportName}`)
    }
    const isHit =
      bindings.some((b) => affectedTargetKeys.has(`${b.targetRelPath}::${b.exportName}`)) ||
      bindings.some((b) => changedRelPaths.has(b.targetRelPath) || allDiffRelPaths.has(b.targetRelPath)) ||
      allDiffRelPaths.has(contractRelPath)

    if (isHit) {
      matchedContracts.push({ contractRelPath, bindings })
    }
  }

  const uncoveredExports = changedExports
    .filter((e) => !coveredKeys.has(`${e.relPath}::${e.exportName}`))
    .map((e) => `${e.relPath}#${e.exportName}`)

  return {
    baseRef,
    changedFiles: tsHunks,
    changedExports,
    directCallers,
    changedRouteFiles,
    matchedContracts,
    uncoveredExports,
    lockFilesInDiff,
  }
}
