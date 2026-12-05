import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { loadLastFailures } from "./ephemeral.js"

function toImportSpecifier(targetRelPath: string): string {
  if (targetRelPath.startsWith("src/")) {
    return `@/${targetRelPath.slice(4).replace(/\.[cm]?[jt]sx?$/, "")}`
  }
  return `../../${targetRelPath.replace(/\.[cm]?[jt]sx?$/, "")}`
}

function serializeJsValue(val: unknown): string {
  if (val === undefined) return "undefined"
  if (val === null) return "null"
  if (typeof val === "number") {
    if (Object.is(val, -0)) return "-0"
    if (Number.isNaN(val)) return "Number.NaN"
    if (val === Infinity) return "Number.POSITIVE_INFINITY"
    if (val === -Infinity) return "Number.NEGATIVE_INFINITY"
    return String(val)
  }
  if (typeof val === "string" || typeof val === "boolean") return JSON.stringify(val)
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? "new Date(Number.NaN)" : `new Date(${JSON.stringify(val.toISOString())})`
  }
  if (Array.isArray(val)) {
    return `[${val.map(serializeJsValue).join(", ")}]`
  }
  if (typeof val === "object") {
    // Handle ISO date strings that came back from JSON.parse of saved args
    const entries = Object.entries(val as Record<string, unknown>).map(
      ([k, v]) => `${JSON.stringify(k)}: ${serializeJsValue(v)}`
    )
    return `{ ${entries.join(", ")} }`
  }
  return JSON.stringify(val)
}

/**
 * Promotes a shrunk failing input from `.gauntlet/last-failures.json` into a permanent,
 * zero-dependency Vitest regression test under `tests/gauntlet/`.
 */
export function promoteFailure(
  repoRoot: string,
  failureId: string,
  opts: { outPath?: string; verifyWithVitest?: boolean } = {}
): { outPath: string; relOutPath: string; failureId: string } {
  const records = loadLastFailures(repoRoot)
  const record = records.find((r) => r.id === failureId)
  if (!record) {
    const available = records.map((r) => r.id).join(", ") || "none"
    throw new Error(`Failure id "${failureId}" not found in .gauntlet/last-failures.json (available: ${available})`)
  }

  const slug = record.exportName.replace(/[^a-zA-Z0-9_-]+/g, "-").toLowerCase()
  const relOutPath = opts.outPath ?? `tests/gauntlet/${slug}-${record.id}.test.ts`
  const absOutPath = path.isAbsolute(relOutPath) ? relOutPath : path.resolve(repoRoot, relOutPath)
  mkdirSync(path.dirname(absOutPath), { recursive: true })

  const importPath = toImportSpecifier(record.targetRelPath)
  const argsLiteral = record.args.map(serializeJsValue).join(", ")

  const content = `import { describe, expect, it } from "vitest"
import { ${record.exportName} } from ${JSON.stringify(importPath)}

/**
 * Promoted Gauntlet regression test (${record.id})
 * Contract: ${record.contractPath}
 * Rule: ${record.rule}
 * Original hint: ${record.hint.replace(/\*\//g, "* /")}
 */
describe(${JSON.stringify(`gauntlet regression: ${record.exportName} (${record.rule})`)}, () => {
  it(${JSON.stringify(`handles promoted counterexample ${record.id} without breaking "${record.rule}"`)}, async () => {
    const result = await ${record.exportName}(${argsLiteral})
    expect(result).toBeDefined()
  })
})
`
  writeFileSync(absOutPath, content, "utf8")

  if (opts.verifyWithVitest) {
    execFileSync("npx", ["vitest", "run", relOutPath], {
      cwd: repoRoot,
      stdio: "pipe",
    })
  }

  return {
    outPath: absOutPath,
    relOutPath,
    failureId: record.id,
  }
}
