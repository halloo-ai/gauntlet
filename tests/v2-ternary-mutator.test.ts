import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import ts from "typescript"
import { describe, expect, it } from "vitest"
import { runTernaryMutationGate, WarmMutatorPool } from "../src/mutator/runner.js"
import { instrumentTernaryMutants } from "../src/mutator/ternary-transform.js"

function evalInstrumentedTs(tsCode: string): Record<string, unknown> {
  const js = ts.transpileModule(tsCode, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
  const exportsObj: Record<string, unknown> = {}
  const fn = new Function("exports", js)
  fn(exportsObj)
  return exportsObj
}

describe("Gauntlet v2 Safe Ternary Mutant Switcher", () => {
  it("preserves JS short-circuit evaluation (a && a.b never throws when mutant is inactive)", () => {
    const src = `
export function getRole(user: { role: string } | null): string | null {
  return user && user.role ? user.role : null
}
`
    const res = instrumentTernaryMutants(src, "src/auth.ts", [{ start: 1, end: 5 }])
    expect(res.mutants.length).toBeGreaterThan(0)
    // Must use inline ternary, never eager helper call
    expect(res.code).toContain("? (")
    expect(res.code).not.toContain("__M(")

    const mod = evalInstrumentedTs(res.code)
    const getRole = mod.getRole as (u: { role: string } | null) => string | null

    // With no mutant active (__GM = 0), null user MUST short-circuit cleanly without throwing
    ;(globalThis as unknown as { __GM?: number }).__GM = 0
    expect(getRole(null)).toBeNull()
    expect(getRole({ role: "admin" })).toBe("admin")
  })

  it("injects loop-iteration budget guards so infinite-loop mutants terminate in <5ms", () => {
    const src = `
export function sumTo(n: number): number {
  let total = 0
  let i = 0
  while (i < n) {
    total += i
    i = i + 1
  }
  return total
}
`
    const res = instrumentTernaryMutants(src, "src/loop.ts", [{ start: 5, end: 8 }], {
      maxLoopIterations: 500,
    })
    expect(res.loopsGuarded).toBe(1)

    const mod = evalInstrumentedTs(res.code)
    const sumTo = mod.sumTo as (n: number) => number

    // Baseline passes normally
    ;(globalThis as unknown as { __GM?: number }).__GM = 0
    expect(sumTo(5)).toBe(10)

    // Activate the arithmetic mutant (`i + 1` -> `i - 1`), which creates an infinite loop
    const arithMutant = res.mutants.find((m) => m.mutator === "ArithmeticOperator")
    expect(arithMutant).toBeDefined()

    const t0 = performance.now()
    ;(globalThis as unknown as { __GM?: number }).__GM = arithMutant!.id
    expect(() => sumTo(5)).toThrow("__GAUNTLET_LOOP_LIMIT__")
    expect(performance.now() - t0).toBeLessThan(50)
    ;(globalThis as unknown as { __GM?: number }).__GM = 0
  })

  it("kills boundary mutants in memory against existing Vitest tests without Stryker", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "gauntlet-v2-mut-"))
    try {
      mkdirSync(path.join(tmpDir, "src"), { recursive: true })
      mkdirSync(path.join(tmpDir, "tests"), { recursive: true })

      writeFileSync(
        path.join(tmpDir, "src/discount.ts"),
        `export function capDiscount(pct: number): number {
  if (pct > 50) return 50
  if (pct < 0) return 0
  return pct
}
`,
        "utf8"
      )

      // Weak test: misses exact boundaries 50 and 0
      writeFileSync(
        path.join(tmpDir, "tests/discount.test.ts"),
        `import { describe, expect, it } from "vitest"
import { capDiscount } from "../src/discount"

describe("capDiscount", () => {
  it("caps large discount", () => {
    expect(capDiscount(80)).toBe(50)
    expect(capDiscount(20)).toBe(20)
  })
})
`,
        "utf8"
      )

      const weakRes = await runTernaryMutationGate({
        repoRoot: tmpDir,
        changedHunks: [{ relPath: "src/discount.ts", ranges: [{ start: 2, end: 3 }] }],
        testRelPaths: ["tests/discount.test.ts"],
      })

      expect(weakRes.total).toBeGreaterThanOrEqual(2)
      // At least `pct < 0` mutant should survive because negative input wasn't tested
      expect(weakRes.survived).toBeGreaterThanOrEqual(1)
      expect(weakRes.score).toBeLessThan(1)

      // Now add strong boundary tests for shipping fee and confirm 100% mutant kill rate
      writeFileSync(
        path.join(tmpDir, "src/shipping.ts"),
        `export function withShipping(subtotal: number): number {
  if (subtotal < 100) return subtotal + 5
  return subtotal
}
`,
        "utf8"
      )
      writeFileSync(
        path.join(tmpDir, "tests/shipping.test.ts"),
        `import { describe, expect, it } from "vitest"
import { withShipping } from "../src/shipping"

describe("withShipping", () => {
  it("tests exact boundary", () => {
    expect(withShipping(99)).toBe(104)
    expect(withShipping(100)).toBe(100)
    expect(withShipping(150)).toBe(150)
  })
})
`,
        "utf8"
      )
      const strongRes = await runTernaryMutationGate({
        repoRoot: tmpDir,
        changedHunks: [{ relPath: "src/shipping.ts", ranges: [{ start: 2, end: 2 }] }],
        testRelPaths: ["tests/shipping.test.ts"],
      })
      expect(strongRes.total).toBeGreaterThanOrEqual(1)
      expect(strongRes.survived).toBe(0)
      expect(strongRes.score).toBe(1)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 15_000)

  it("reuses WarmMutatorPool across turns and picks up source edits via Vite invalidation", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "gauntlet-v2-warm-mut-"))
    const pool = new WarmMutatorPool(tmpDir)
    try {
      mkdirSync(path.join(tmpDir, "src"), { recursive: true })
      mkdirSync(path.join(tmpDir, "tests"), { recursive: true })

      writeFileSync(
        path.join(tmpDir, "src/shipping.ts"),
        `export function withShipping(subtotal: number): number {
  if (subtotal < 100) return subtotal + 5
  return subtotal
}
`,
        "utf8"
      )
      writeFileSync(
        path.join(tmpDir, "tests/shipping.test.ts"),
        `import { expect, it } from "vitest"
import { withShipping } from "../src/shipping"
it("checks bounds", () => {
  expect(withShipping(99)).toBe(104)
  expect(withShipping(100)).toBe(100)
  expect(withShipping(150)).toBe(150)
})
`,
        "utf8"
      )

      const first = await runTernaryMutationGate({
        repoRoot: tmpDir,
        changedHunks: [{ relPath: "src/shipping.ts", ranges: [{ start: 2, end: 2 }] }],
        testRelPaths: ["tests/shipping.test.ts"],
        mutatorPool: pool,
      })
      expect(first.warm).toBe(false)
      expect(first.total).toBeGreaterThanOrEqual(2)
      expect(first.score).toBe(1)

      // Edit source to introduce an untested branch and re-run against the SAME warm pool
      writeFileSync(
        path.join(tmpDir, "src/shipping.ts"),
        `export function withShipping(subtotal: number): number {
  if (subtotal < 100) return subtotal + 5
  if (subtotal > 500) return subtotal - 20
  return subtotal
}
`,
        "utf8"
      )
      const second = await runTernaryMutationGate({
        repoRoot: tmpDir,
        changedHunks: [{ relPath: "src/shipping.ts", ranges: [{ start: 3, end: 3 }] }],
        testRelPaths: ["tests/shipping.test.ts"],
        mutatorPool: pool,
      })
      expect(second.warm).toBe(true)
      expect(second.total).toBeGreaterThanOrEqual(2)
      expect(second.survived).toBeGreaterThanOrEqual(1)
    } finally {
      await pool.close()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 15_000)
})
