import { describe, expect, it } from "vitest"
import { scanSourceForAntiCheat } from "../src/anti-cheat.js"
import type { GauntletVerdict } from "../src/types.js"
import {
  deepClone,
  deepEqual,
  estimateTokens,
  formatVerdictWithinBudget,
  safeSerialize,
  stripAnsi,
} from "../src/verdict.js"

describe("Static Anti-Cheat Guard & Token-Budgeted Verdict", () => {
  it("rejects .skip, .only, try/catch around assertions, inflated timeouts, secret env reads, and real provider hosts", () => {
    const badSource = `
      it.skip("skipped", () => {})
      describe.only("focused", () => {})
      try {
        expect(1).toBe(2)
      } catch {}
      const cfg = { testTimeout: 999999 }
      const db = process.env.DATABASE_URL
      const url = "https://graph.facebook.com/v20.0/123"
    `
    const violations = scanSourceForAntiCheat(badSource, "contracts/bad.contract.ts", "fast", {
      blockedHosts: ["graph.facebook.com"],
    })
    const rules = violations.map((v) => v.rule)
    expect(rules).toContain("anti_cheat.no_skip_or_only")
    expect(rules).toContain("anti_cheat.no_try_catch_assertions")
    expect(rules).toContain("anti_cheat.timeout_above_budget")
    expect(rules).toContain("anti_cheat.no_secret_env_access")
    expect(rules).toContain("anti_cheat.no_real_provider_hosts")
  })

  it("allows clean contracts within tier budget (including changes.only)", () => {
    const cleanSource = `
      import { changes, contract, invariant, forbid } from "gauntlet-verify"
      export default contract(fn, {
        intent: "clean contract",
        invariants: [invariant("ok", (r) => r >= 0)],
        forbid: [forbid.throws(), forbid.exceedsMs(500)],
        changes: [changes.only("total", "when clamped")],
      })
    `
    expect(scanSourceForAntiCheat(cleanSource, "contracts/clean.contract.ts", "fast")).toEqual([])
  })

  it("strips ANSI codes, serializes edge values safely, and enforces token budget even on 50 failures", () => {
    expect(stripAnsi("\u001b[31mError\u001b[0m")).toBe("Error")

    const circular: Record<string, unknown> = { negZero: -0, nan: NaN, inf: Infinity }
    circular.self = circular
    const serialized = safeSerialize(circular) as Record<string, unknown>
    expect(serialized.negZero).toBe("-0")
    expect(serialized.nan).toBe("NaN")
    expect(serialized.inf).toBe("Infinity")
    expect(serialized.self).toBe("[Circular]")

    expect(deepEqual(deepClone(circular), circular)).toBe(true)

    const bloatedVerdict: GauntletVerdict = {
      status: "FAIL",
      tier: "fast",
      contract_hash: "abc123def456",
      contracts_run: ["contracts/big.contract.ts"],
      failures: Array.from({ length: 50 }, (_, i) => ({
        id: `f-${i + 1}`,
        rule: `invariant_${i}`,
        counterexample: { payload: "x".repeat(300), index: i },
        got: { error: "y".repeat(300) },
        at: `src/module.ts:${i + 10}`,
        verdict: "IMPL_BUG" as const,
        hint: "z".repeat(200),
      })),
      dropped_test_bugs: 0,
      mutation_score: 0.72,
      surviving_mutants: Array.from({ length: 15 }, (_, i) => ({
        at: `src/module.ts:${i}`,
        mutator: "RelationalOperator",
        diff: "a".repeat(200),
      })),
      undeclared_diffs: 0,
      goalpost_moved: false,
      ms: 420,
    }

    const compact = formatVerdictWithinBudget(bloatedVerdict, 500)
    expect(estimateTokens(compact)).toBeLessThanOrEqual(500)
    const parsed = JSON.parse(compact) as GauntletVerdict
    expect(parsed.status).toBe("FAIL")
    expect(parsed.contract_hash).toBe("abc123def456")
    expect(parsed.failures.length).toBeGreaterThanOrEqual(1)
    expect(parsed.truncated_failures).toBeGreaterThan(0)
  })
})
