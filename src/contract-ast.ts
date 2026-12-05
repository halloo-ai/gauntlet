import { existsSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import ts from "typescript"

export type ContractKind = "fn" | "ui" | "browser"

export interface ContractTargetBinding {
  kind: ContractKind
  contractRelPath: string
  contractVarName?: string
  targetRelPath: string
  targetAbsPath: string
  exportName: string
  line: number
}

/**
 * Resolves a module specifier imported inside a contract file (relative or `@/...`)
 * to an absolute `.ts`/`.tsx` file inside `repoRoot`.
 */
export function resolveModulePath(
  repoRoot: string,
  fromFileAbsPath: string,
  specifier: string
): string | null {
  let base: string
  if (specifier.startsWith("@/")) {
    base = path.join(repoRoot, "src", specifier.slice(2))
  } else if (specifier.startsWith(".")) {
    base = path.resolve(path.dirname(fromFileAbsPath), specifier)
  } else {
    return null
  }

  const normalized = base.replace(/\.js$/, "")
  const candidates = [
    base,
    normalized,
    `${normalized}.ts`,
    `${normalized}.tsx`,
    path.join(normalized, "index.ts"),
    path.join(normalized, "index.tsx"),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  }
  return null
}

function readStringProp(obj: ts.ObjectLiteralExpression, key: string): string | null {
  for (const prop of obj.properties) {
    if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === key) {
      if (ts.isStringLiteral(prop.initializer) || ts.isNoSubstitutionTemplateLiteral(prop.initializer)) {
        return prop.initializer.text
      }
    }
  }
  return null
}

/**
 * Inspects a contract file's TypeScript AST to map every `contract(fn, ...)`,
 * `uiContract(Component, ...)`, and `browserContract(...)` call to its target.
 */
export function resolveContractTargets(
  repoRoot: string,
  contractPath: string
): ContractTargetBinding[] {
  const absContract = path.isAbsolute(contractPath) ? contractPath : path.resolve(repoRoot, contractPath)
  const contractRelPath = path.relative(repoRoot, absContract).split(path.sep).join("/")
  const source = readFileSync(absContract, "utf8")
  const sf = ts.createSourceFile(absContract, source, ts.ScriptTarget.Latest, true)

  const imports = new Map<string, { targetAbsPath: string; targetRelPath: string; exportName: string }>()
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !stmt.importClause || !ts.isStringLiteral(stmt.moduleSpecifier)) continue
    const spec = stmt.moduleSpecifier.text
    if (spec === "gauntlet" || spec === "gauntlet-verify" || spec === "fast-check" || spec.startsWith("node:")) continue

    const targetAbsPath = resolveModulePath(repoRoot, absContract, spec)
    if (!targetAbsPath) continue
    const targetRelPath = path.relative(repoRoot, targetAbsPath).split(path.sep).join("/")

    const named = stmt.importClause.namedBindings
    if (named && ts.isNamedImports(named)) {
      for (const el of named.elements) {
        const localName = el.name.text
        const exportName = el.propertyName?.text ?? localName
        imports.set(localName, { targetAbsPath, targetRelPath, exportName })
      }
    }
    if (stmt.importClause.name) {
      imports.set(stmt.importClause.name.text, { targetAbsPath, targetRelPath, exportName: "default" })
    }
  }

  const bindings: ContractTargetBinding[] = []
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const fnName = node.expression.text
      let varName: string | undefined
      if (ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) {
        varName = node.parent.name.text
      }
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1

      if ((fnName === "contract" || fnName === "uiContract") && node.arguments.length >= 1) {
        const arg0 = node.arguments[0]
        if (ts.isIdentifier(arg0)) {
          const resolved = imports.get(arg0.text)
          if (resolved) {
            bindings.push({
              kind: fnName === "uiContract" ? "ui" : "fn",
              contractRelPath,
              contractVarName: varName,
              targetRelPath: resolved.targetRelPath,
              targetAbsPath: resolved.targetAbsPath,
              exportName: resolved.exportName,
              line,
            })
          }
        }
      } else if (fnName === "browserContract" && node.arguments.length >= 1 && ts.isObjectLiteralExpression(node.arguments[0])) {
        const obj = node.arguments[0]
        const specPath = readStringProp(obj, "path") ?? contractRelPath
        const specName = readStringProp(obj, "name") ?? varName ?? "browser"
        const candidateRel = specPath.replace(/^\/+/, "")
        const candidateAbs = path.join(repoRoot, candidateRel)
        const targetRelPath = /\.html?$/i.test(candidateRel) && existsSync(candidateAbs) ? candidateRel : contractRelPath
        const targetAbsPath = targetRelPath === contractRelPath ? absContract : candidateAbs
        bindings.push({
          kind: "browser",
          contractRelPath,
          contractVarName: varName,
          targetRelPath,
          targetAbsPath,
          exportName: specName,
          line,
        })
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(sf)
  return bindings
}
