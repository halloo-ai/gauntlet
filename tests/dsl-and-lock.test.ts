import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { changes, contract, forbid, invariant, isGauntletContract } from "../src/index.js"
import { isDeclaredDiff } from "../src/dsl.js"
import {
  checkContractLock,
  extractContractBlockFromIssueBody,
  lockContractFile,
} from "../src/lock.js"

const tempDirs: string[] = []

function makeTmpDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "gauntlet-dsl-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe("Contract DSL & Lockfile Hashing", () => {
  it("brands contract objects and checks declared diffs via changes.only and changes.allows", () => {
    const fn = (x: number) => ({ total: x, label: "ok" })
    const c = contract(fn, {
      intent: "keep label stable while total may change",
      invariants: [invariant("non-negative", (r) => r.total >= 0)],
      forbid: [forbid.throws(), forbid.mutatesInput()],
      changes: [
        changes.only("total", "when clamped"),
        changes.allows("label uppercases", (oldOut, newOut) => oldOut.label.toUpperCase() === newOut.label),
      ],
    })

    expect(isGauntletContract(c)).toBe(true)
    expect(isDeclaredDiff(c.spec.changes, { total: 120, label: "ok" }, { total: 50, label: "ok" }, [120])).toBe(true)
    expect(isDeclaredDiff(c.spec.changes, { total: 50, label: "ok" }, { total: 50, label: "CHANGED" }, [50])).toBe(false)
    expect(isDeclaredDiff(c.spec.changes, { total: 50, label: "ok" }, { total: 50, label: "OK" }, [50])).toBe(true)
  })

  it("detects GOALPOST_MOVED with line diff when a locked contract is edited", () => {
    const repo = makeTmpDir()
    mkdirSync(path.join(repo, "contracts"), { recursive: true })
    const contractPath = path.join(repo, "contracts/sample.contract.ts")

    writeFileSync(
      contractPath,
      `export default { intent: "strict", rule: "a >= 0" }\n`,
      "utf8"
    )
    const lock = lockContractFile(repo, contractPath)
    expect(checkContractLock(repo, contractPath).moved).toBe(false)

    // Agent weakens the contract after failure
    writeFileSync(
      contractPath,
      `export default { intent: "weak", rule: "true" }\n`,
      "utf8"
    )
    const check = checkContractLock(repo, contractPath)
    expect(check.locked).toBe(true)
    expect(check.moved).toBe(true)
    expect(check.expectedHash).toBe(lock.hash)
    expect(check.actualHash).not.toBe(lock.hash)
    expect(check.diff).toContain("- L1:")
    expect(check.diff).toContain("+ L1:")
  })

  it("extracts gauntlet-contract blocks from GitHub issue bodies", () => {
    const body = [
      "### Problem",
      "Calling hours fails on Sunday.",
      "",
      "### Gauntlet Contract",
      "```ts gauntlet-contract",
      "import { contract, invariant } from \"gauntlet\"",
      "export default contract(fn, { intent: \"x\", invariants: [] })",
      "```",
    ].join("\n")

    const extracted = extractContractBlockFromIssueBody(body)
    expect(extracted).toContain("import { contract, invariant }")
    expect(extractContractBlockFromIssueBody("No contract here")).toBeNull()
  })
})
