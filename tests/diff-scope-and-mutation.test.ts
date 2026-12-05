import { execFileSync } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { scopeDiffToContracts } from "../src/diff-scope.js"
import { generateAstMutants } from "../src/micro-mutator.js"
import { runGauntletVerify } from "../src/runner.js"

const tempDirs: string[] = []
function makeTmpDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "gauntlet-scope-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe("TS Compiler Diff Scoping & Line-Scoped Mutation Gate", () => {
  it("maps private helper edits up to exported functions, direct callers, and matching contracts", () => {
    const repo = makeTmpDir()
    execFileSync("git", ["init"], { cwd: repo, stdio: "pipe" })
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo, stdio: "pipe" })
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repo, stdio: "pipe" })

    mkdirSync(path.join(repo, "src"), { recursive: true })
    mkdirSync(path.join(repo, "contracts"), { recursive: true })
    writeFileSync(
      path.join(repo, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { target: "ES2022", module: "ESNext", strict: true } }),
      "utf8"
    )
    writeFileSync(
      path.join(repo, "src/pricing.ts"),
      `function helperCap(pct: number): number {
  return Math.min(pct, 50)
}

export function applyDiscount(subtotal: number, pct: number): number {
  return subtotal * (1 - helperCap(pct) / 100)
}
`,
      "utf8"
    )
    writeFileSync(
      path.join(repo, "src/checkout.ts"),
      `import { applyDiscount } from "./pricing"

export function checkoutTotal(amount: number): number {
  return applyDiscount(amount, 20)
}
`,
      "utf8"
    )
    writeFileSync(
      path.join(repo, "contracts/pricing.contract.ts"),
      `import { contract, invariant } from "gauntlet"
import { applyDiscount } from "../src/pricing"
export default contract(applyDiscount, { intent: "cap at 50%", invariants: [invariant("ok", (r) => r >= 0)] })
`,
      "utf8"
    )
    execFileSync("git", ["add", "."], { cwd: repo, stdio: "pipe" })
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo, stdio: "pipe" })

    // Edit ONLY the private helper line!
    writeFileSync(
      path.join(repo, "src/pricing.ts"),
      `function helperCap(pct: number): number {
  return Math.min(Math.max(0, pct), 50)
}

export function applyDiscount(subtotal: number, pct: number): number {
  return subtotal * (1 - helperCap(pct) / 100)
}
`,
      "utf8"
    )

    const scoped = scopeDiffToContracts(repo, "HEAD")
    expect(scoped.changedExports.some((e) => e.exportName === "applyDiscount" && e.viaHelper === "helperCap")).toBe(true)
    expect(scoped.directCallers.some((c) => c.callerName === "checkoutTotal" && c.callsExport === "applyDiscount")).toBe(true)
    expect(scoped.matchedContracts.some((m) => m.contractRelPath === "contracts/pricing.contract.ts")).toBe(true)
  })

  it("generates mutants strictly inside changed line ranges and fails weak contracts below 80% threshold", async () => {
    const repo = makeTmpDir()
    mkdirSync(path.join(repo, "src"), { recursive: true })
    mkdirSync(path.join(repo, "contracts"), { recursive: true })

    const targetFile = path.join(repo, "src/calc.ts")
    writeFileSync(
      targetFile,
      `export function isAdult(age: number): boolean {
  if (age >= 18) {
    return true
  }
  return false
}
`,
      "utf8"
    )

    const mutants = generateAstMutants(targetFile, "src/calc.ts", [{ start: 2, end: 4 }])
    expect(mutants.length).toBeGreaterThanOrEqual(2)
    expect(mutants.every((m) => m.line >= 2 && m.line <= 4)).toBe(true)

    // Now test mutation gate against a deliberately weak vs strong contract using real runner
    const weakContract = path.join(repo, "contracts/weak.contract.ts")
    writeFileSync(
      weakContract,
      `import { contract, fc, invariant } from "gauntlet"
import { isAdult } from "../src/calc"
export default contract(isAdult, {
  intent: "weak contract that accepts any boolean",
  inputs: () => [fc.integer({ min: 0, max: 100 })],
  invariants: [invariant("returns boolean", (r) => typeof r === "boolean")],
  numRuns: 10,
})
`,
      "utf8"
    )

    // Resolve-pkg locates Gauntlet's own package & dependencies without any repo symlink needed.
    const weakVerdict = await runGauntletVerify({
      repoRoot: repo,
      diffRef: "HEAD",
      tier: "deep",
      budgetTokens: 2000,
      contractPaths: [weakContract],
      mutationThreshold: 0.8,
      mutatorMode: "ast",
      ci: false,
      keep: false,
      noOracle: true,
    })
    expect(weakVerdict.status).toBe("FAIL")
    expect(weakVerdict.mutation_score).toBeLessThan(0.8)
    expect(weakVerdict.failures.some((f) => f.rule === "mutation_gate")).toBe(true)

    const strongContract = path.join(repo, "contracts/strong.contract.ts")
    writeFileSync(
      strongContract,
      `import { contract, fc, invariant } from "gauntlet"
import { isAdult } from "../src/calc"
export default contract(isAdult, {
  intent: "true iff age >= 18",
  inputs: () => [fc.integer({ min: 0, max: 40 })],
  examples: [[17], [18]],
  invariants: [invariant("exact threshold", (r, [age]) => r === (age >= 18))],
  numRuns: 30,
})
`,
      "utf8"
    )
    const strongVerdict = await runGauntletVerify({
      repoRoot: repo,
      diffRef: "HEAD",
      tier: "deep",
      budgetTokens: 2000,
      contractPaths: [strongContract],
      mutationThreshold: 0.8,
      mutatorMode: "ast",
      ci: false,
      keep: false,
      noOracle: true,
    })
    expect(strongVerdict.status).toBe("PASS")
    expect(strongVerdict.mutation_score).toBeGreaterThanOrEqual(0.8)
  }, 60000)
})
