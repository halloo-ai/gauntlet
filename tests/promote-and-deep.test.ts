import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import * as fc from "fast-check"
import { afterEach, describe, expect, it } from "vitest"
import { contract, invariant } from "../src/index.js"
import { createEphemeralRunDir, saveLastFailures } from "../src/ephemeral.js"
import { probeNextRouteHandler } from "../src/http-probe.js"
import { runInterleavingCheck } from "../src/interleaving.js"
import { promoteFailure } from "../src/promote.js"

const tempDirs: string[] = []
function makeTmpDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "gauntlet-deep-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe("Ephemeral Runs, Promote Command, Interleaving & Route Probes", () => {
  it("cleans up ephemeral run folder and promotes a saved failure into a standalone Vitest test", () => {
    const repo = makeTmpDir()
    const run = createEphemeralRunDir(repo, false)
    expect(existsSync(run.runDir)).toBe(true)
    run.cleanup()
    expect(existsSync(run.runDir)).toBe(false)

    mkdirSync(path.join(repo, "src"), { recursive: true })
    writeFileSync(
      path.join(repo, "src/discount.ts"),
      `export function calc(x: number): number { return x }\n`,
      "utf8"
    )
    saveLastFailures(repo, [
      {
        id: "f-01",
        contractPath: "contracts/discount.contract.ts",
        targetRelPath: "src/discount.ts",
        exportName: "calc",
        rule: "never negative",
        args: [-5],
        got: -5,
        verdict: "IMPL_BUG",
        hint: "negative input returned negative",
        at: "src/discount.ts:1",
        createdAt: new Date().toISOString(),
      },
    ])

    const promoted = promoteFailure(repo, "f-01")
    expect(promoted.relOutPath).toBe("tests/gauntlet/calc-f-01.test.ts")
    const content = readFileSync(promoted.outPath, "utf8")
    expect(content).toContain(`from "vitest"`)
    expect(content).not.toContain(`from "gauntlet"`)
    expect(content).toContain("calc(-5)")
  })

  it("detects async race condition under fc.scheduler() interleaving", async () => {
    let balance = 100
    let withdrewCount = 0

    // Racy check-then-act async function
    async function withdrawOnce(amount: number): Promise<boolean> {
      const snap = balance
      await Promise.resolve()
      if (snap >= amount) {
        await Promise.resolve()
        balance = snap - amount
        withdrewCount++
        return true
      }
      return false
    }

    const raceContract = contract(withdrawOnce, {
      intent: "concurrent withdrawals never overspend balance",
      invariants: [
        invariant("balance never negative", () => balance >= 0),
        invariant("at most one full withdrawal succeeds", () => withdrewCount <= 1),
      ],
      concurrent: true,
    })

    const res = await runInterleavingCheck(raceContract, [fc.constant(80)], {
      repoRoot: path.resolve(__dirname, ".."),
      numRuns: 20,
    })
    expect(res.ok).toBe(false)
    expect(res.hint).toContain("Concurrent interleaving")
  })

  it("flags unguarded screenOnly Next.js route handlers accepting API keys", async () => {
    const repo = makeTmpDir()
    symlinkSync(
      path.resolve(__dirname, "../node_modules"),
      path.join(repo, "node_modules"),
      process.platform === "win32" ? "junction" : "dir"
    )
    mkdirSync(path.join(repo, "src/app/api/unguarded"), { recursive: true })
    const routePath = "src/app/api/unguarded/route.ts"
    writeFileSync(
      path.join(repo, routePath),
      `export async function POST(req: Request) {
        // Bug: accidentally returns 200 to API key without checking session!
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }\n`,
      "utf8"
    )

    const failures = await probeNextRouteHandler(repo, routePath, {
      path: "/api/unguarded",
      method: "POST",
      screenOnly: true,
      authRequired: true,
    })
    expect(failures.some((f) => f.rule === "http_probe.api_key_rejected_on_screen_only")).toBe(true)
    expect(failures.some((f) => f.rule === "http_probe.unauthenticated_request")).toBe(true)
  })
})
