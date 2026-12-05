import { readFileSync } from "node:fs"
import path from "node:path"
import ts from "typescript"
import type { AntiCheatViolation, Tier } from "./types.js"

const FORBIDDEN_TEST_MODIFIERS = new Set(["skip", "only", "todo"])
const FORBIDDEN_TEST_GLOBALS = new Set(["xit", "fit", "xtest", "xdescribe", "fdescribe"])
const DEFAULT_SECRET_ENV_KEYS = [
  "DATABASE_URL",
  "JWT_SECRET",
  "ENCRYPTION_KEY",
  "PRIVATE_KEY",
]

export interface AntiCheatOptions {
  blockedHosts?: string[]
  secretEnvKeys?: string[]
}

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
}

function containsAssertionOrInvariant(node: ts.Node): boolean {
  let found = false
  function visit(n: ts.Node) {
    if (found) return
    if (ts.isCallExpression(n)) {
      const text = n.expression.getText()
      if (
        text === "expect" ||
        text === "invariant" ||
        text === "uiInvariant" ||
        text === "uiContract" ||
        text === "browserContract" ||
        text === "assert" ||
        text === "fc.assert" ||
        text.startsWith("expect(")
      ) {
        found = true
        return
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(node)
  return found
}

export function scanSourceForAntiCheat(
  sourceText: string,
  relPath: string,
  tier: Tier,
  opts: AntiCheatOptions = {}
): AntiCheatViolation[] {
  const sf = ts.createSourceFile(relPath, sourceText, ts.ScriptTarget.Latest, true)
  const violations: AntiCheatViolation[] = []
  const maxTimeoutMs = tier === "fast" ? 10_000 : 300_000
  const secretEnvKeys = opts.secretEnvKeys ?? DEFAULT_SECRET_ENV_KEYS
  const blockedHosts = (opts.blockedHosts ?? []).map((h) => h.toLowerCase())

  function visit(node: ts.Node) {
    // 1. .skip / .only / .todo or xit / fit / xdescribe / fdescribe
    if (ts.isCallExpression(node)) {
      if (ts.isPropertyAccessExpression(node.expression)) {
        const propName = node.expression.name.text
        const receiverName = node.expression.expression.getText(sf)
        if (FORBIDDEN_TEST_MODIFIERS.has(propName) && !(propName === "only" && receiverName === "changes")) {
          violations.push({
            at: `${relPath}:${lineOf(sf, node)}`,
            rule: "anti_cheat.no_skip_or_only",
            detail: `Forbidden ".${propName}()" modifier detected`,
          })
        }
        // Check exceedsMs(n) or setTimeout(..., n)
        if (propName === "exceedsMs" && node.arguments.length > 0 && ts.isNumericLiteral(node.arguments[0])) {
          const val = Number(node.arguments[0].text)
          if (val > maxTimeoutMs) {
            violations.push({
              at: `${relPath}:${lineOf(sf, node)}`,
              rule: "anti_cheat.timeout_above_budget",
              detail: `exceedsMs(${val}) exceeds ${tier} tier ceiling of ${maxTimeoutMs}ms`,
            })
          }
        }
      } else if (ts.isIdentifier(node.expression)) {
        const fnName = node.expression.text
        if (FORBIDDEN_TEST_GLOBALS.has(fnName)) {
          violations.push({
            at: `${relPath}:${lineOf(sf, node)}`,
            rule: "anti_cheat.no_skip_or_only",
            detail: `Forbidden "${fnName}()" call detected`,
          })
        }
      }
    }

    // 2. try/catch around assertions or invariants
    if (ts.isTryStatement(node) && node.catchClause) {
      if (containsAssertionOrInvariant(node.tryBlock)) {
        violations.push({
          at: `${relPath}:${lineOf(sf, node)}`,
          rule: "anti_cheat.no_try_catch_assertions",
          detail: "try/catch wrapping assertions or invariants is forbidden",
        })
      }
    }

    // 3. Timeout object property overrides (e.g. testTimeout: 999999)
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name)) {
      if (
        (node.name.text === "testTimeout" || node.name.text === "hookTimeout") &&
        ts.isNumericLiteral(node.initializer)
      ) {
        const val = Number(node.initializer.text)
        if (val > maxTimeoutMs) {
          violations.push({
            at: `${relPath}:${lineOf(sf, node)}`,
            rule: "anti_cheat.timeout_above_budget",
            detail: `${node.name.text}: ${val} exceeds ${tier} tier ceiling of ${maxTimeoutMs}ms`,
          })
        }
      }
    }

    // 4. Direct process.env secret access
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.expression.getText(sf) === "process" &&
      node.expression.name.text === "env"
    ) {
      const envKey = node.name.text
      if (
        secretEnvKeys.includes(envKey) ||
        /_SECRET$|_API_KEY$|_TOKEN$/.test(envKey)
      ) {
        violations.push({
          at: `${relPath}:${lineOf(sf, node)}`,
          rule: "anti_cheat.no_secret_env_access",
          detail: `Forbidden secret access: process.env.${envKey}`,
        })
      }
    }

    // 5. Configured blocked hosts in string literals
    if (blockedHosts.length > 0 && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) {
      const text = node.text.toLowerCase()
      for (const host of blockedHosts) {
        if (text.includes(host)) {
          violations.push({
            at: `${relPath}:${lineOf(sf, node)}`,
            rule: "anti_cheat.no_real_provider_hosts",
            detail: `Forbidden external host "${host}" referenced`,
          })
        }
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(sf)
  return violations
}

export function scanFileForAntiCheat(
  repoRoot: string,
  filePath: string,
  tier: Tier,
  opts: AntiCheatOptions = {}
): AntiCheatViolation[] {
  const abs = path.isAbsolute(filePath) ? filePath : path.resolve(repoRoot, filePath)
  const rel = path.relative(repoRoot, abs).split(path.sep).join("/")
  const content = readFileSync(abs, "utf8")
  return scanSourceForAntiCheat(content, rel, tier, opts)
}
