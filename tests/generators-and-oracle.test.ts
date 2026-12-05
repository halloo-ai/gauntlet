import { execFileSync } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import * as fc from "fast-check"
import { afterEach, describe, expect, it } from "vitest"
import { z } from "zod"
import { adversarial, changes, contract, forbid, fromZod, invariant } from "../src/index.js"
import { createBaseWorktree, evaluateWithOracle } from "../src/oracle.js"
import { synthesizeInputsForContract } from "../src/type-gen.js"

const tempDirs: string[] = []
function makeTmpDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "gauntlet-oracle-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe("Adversarial Generators, Type-Gen & Worktree Oracle", () => {
  it("fromZod generates valid values matching a Zod 4 schema", () => {
    const schema = z.object({
      days: z.array(z.number().int().min(1).max(7)).min(1),
      mode: z.enum(["ACTIVE", "PAUSED"]),
      flag: z.boolean(),
    })

    const arb = fromZod(schema)
    const samples = fc.sample(arb, 20)
    expect(samples.length).toBe(20)
    for (const sample of samples) {
      expect(schema.safeParse(sample).success).toBe(true)
    }
  })

  it("synthesizes fast-check arbitraries from TypeScript function signatures", () => {
    const repo = makeTmpDir()
    mkdirSync(path.join(repo, "src"), { recursive: true })
    mkdirSync(path.join(repo, "contracts"), { recursive: true })
    writeFileSync(
      path.join(repo, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { target: "ES2022", module: "ESNext", strict: true } }),
      "utf8"
    )
    writeFileSync(
      path.join(repo, "src/math.ts"),
      `export function clampDiscount(subtotal: number, mode: "pct" | "flat"): number {
        return mode === "pct" ? Math.max(0, subtotal) : subtotal
      }\n`,
      "utf8"
    )
    const contractPath = path.join(repo, "contracts/math.contract.ts")
    writeFileSync(
      contractPath,
      `import { contract, invariant } from "gauntlet"
      import { clampDiscount } from "../src/math"
      export default contract(clampDiscount, { intent: "test", invariants: [invariant("n", () => true)] })\n`,
      "utf8"
    )

    const arb = synthesizeInputsForContract(repo, contractPath, "clampDiscount")
    const samples = fc.sample(arb, 15)
    expect(samples.length).toBe(15)
    for (const [subtotal, mode] of samples) {
      expect(typeof subtotal).toBe("number")
      expect(mode === "pct" || mode === "flat").toBe(true)
    }
  })

  it("classifies IMPL_BUG, TEST_BUG (auto-dropped), and CONTRACT_AMBIGUOUS across old-vs-new oracle", async () => {
    const repoRoot = process.cwd()

    // 1. IMPL_BUG: breaks locked invariant
    const brokenDiscount = (subtotal: number, pct: number) => ({ total: subtotal * (1 - pct / 100) })
    const oldDiscount = (subtotal: number, pct: number) => ({
      total: pct < 0 ? subtotal : subtotal * (1 - pct / 100),
    })
    const c1 = contract(brokenDiscount, {
      intent: "never above original",
      invariants: [invariant("never above original", (r, [sub]) => r.total <= sub)],
      forbid: [forbid.throws()],
    })
    const implBug = await evaluateWithOracle(c1, [100, -10], {
      oldTarget: oldDiscount,
      repoRoot,
      inputOrigin: "explicit",
    })
    expect(implBug.ok).toBe(false)
    expect(implBug.classification).toBe("IMPL_BUG")

    // 2. TEST_BUG: auto-generated invalid domain input throws identically on old and new
    const strictParse = (tz: string) => {
      if (tz === "Bad/Zone") throw new RangeError("Invalid time zone")
      return tz
    }
    const c2 = contract(strictParse, {
      intent: "parse timezone",
      invariants: [invariant("returns string", (r) => typeof r === "string")],
    })
    const testBug = await evaluateWithOracle(c2, ["Bad/Zone"], {
      oldTarget: strictParse,
      repoRoot,
      inputOrigin: "auto",
    })
    expect(testBug.ok).toBe(false)
    expect(testBug.classification).toBe("TEST_BUG")

    // 3. CONTRACT_AMBIGUOUS: invariants hold, but old and new differ without a changes() rule
    const oldFn = (x: number) => ({ v: x, note: "old" })
    const newFn = (x: number) => ({ v: x, note: "new" })
    const c3 = contract(newFn, {
      intent: "preserve v >= 0",
      invariants: [invariant("non-neg", (r) => r.v >= 0)],
      changes: [changes.only("otherField", "only otherField may change")],
    })
    const ambiguous = await evaluateWithOracle(c3, [5], {
      oldTarget: oldFn,
      repoRoot,
      inputOrigin: "explicit",
    })
    expect(ambiguous.ok).toBe(false)
    expect(ambiguous.classification).toBe("CONTRACT_AMBIGUOUS")
  })

  it("checks out a detached git worktree for base commit and cleans it up", () => {
    const repo = makeTmpDir()
    execFileSync("git", ["init"], { cwd: repo, stdio: "pipe" })
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo, stdio: "pipe" })
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repo, stdio: "pipe" })
    writeFileSync(path.join(repo, "file.ts"), "export const x = 1\n", "utf8")
    execFileSync("git", ["add", "."], { cwd: repo, stdio: "pipe" })
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo, stdio: "pipe" })
    writeFileSync(path.join(repo, "file.ts"), "export const x = 2\n", "utf8")

    const runDir = path.join(repo, ".gauntlet/run-1")
    const wt = createBaseWorktree(repo, runDir, "HEAD")
    expect(wt).not.toBeNull()
    expect(wt!.worktreePath).toContain("base-worktree")
    wt!.cleanup()

    const list = execFileSync("git", ["worktree", "list"], { cwd: repo, encoding: "utf8" })
    expect(list).not.toContain("base-worktree")

    // Adversarial generator sanity
    expect(fc.sample(adversarial.hhmm({ includeHostile: true }), 5).length).toBe(5)
  })
})
