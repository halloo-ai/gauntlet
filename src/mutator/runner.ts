import { existsSync, readFileSync, realpathSync } from "node:fs"
import path from "node:path"
import type { Vitest } from "vitest/node"
import { createVitest } from "vitest/node"
import type { ChangedFileHunks } from "../diff-scope.js"
import type { SurvivingMutant } from "../types.js"
import {
  instrumentTernaryMutants,
  type TernaryMutantDescriptor,
} from "./ternary-transform.js"

export interface TernaryMutationRunResult {
  score: number
  killed: number
  survived: number
  total: number
  loopsGuarded: number
  survivingMutants: SurvivingMutant[]
  ms: number
  warm?: boolean
}

export interface TernaryMutationGateOpts {
  repoRoot: string
  changedHunks: ChangedFileHunks[]
  testRelPaths: string[]
  maxMutants?: number
  maxLoopIterations?: number
  mutantTimeoutMs?: number
  mutatorPool?: WarmMutatorPool
}

/**
 * Persistent warm Vitest instance with an in-memory ternary-mutator Vite plugin.
 * Eliminates per-turn `createVitest()` + `standalone()` startup overhead inside the daemon.
 */
export class WarmMutatorPool {
  private readonly repoRoot: string
  private readonly defaultTimeoutMs: number
  private readonly activeInstrumented = new Map<string, string>()
  private vitest: Vitest | null = null
  private runs = 0

  constructor(repoRoot: string, opts: { mutantTimeoutMs?: number } = {}) {
    this.repoRoot = path.resolve(repoRoot)
    this.defaultTimeoutMs = opts.mutantTimeoutMs ?? 3000
  }

  private async ensureReady(): Promise<{ vitest: Vitest; warm: boolean }> {
    if (this.vitest) {
      return { vitest: this.vitest, warm: true }
    }
    const activeInstrumented = this.activeInstrumented
    const mutatorPlugin = {
      name: "gauntlet-ternary-mutator",
      enforce: "pre" as const,
      transform(_code: string, id: string) {
        const cleanId = id.split("?")[0]
        const resolved = path.resolve(cleanId)
        let instrumented = activeInstrumented.get(resolved)
        if (instrumented === undefined) {
          try {
            instrumented = activeInstrumented.get(realpathSync(resolved))
          } catch {
            // ignore
          }
        }
        if (instrumented !== undefined) {
          return { code: instrumented, map: null }
        }
        return null
      },
    }

    const vitest = await createVitest(
      "test",
      {
        root: this.repoRoot,
        watch: false,
        run: true,
        reporters: [],
        silent: true,
        isolate: false,
        fileParallelism: false,
        pool: "threads",
        testTimeout: this.defaultTimeoutMs,
        passWithNoTests: true,
      },
      {
        plugins: [mutatorPlugin],
      }
    )
    await vitest.standalone()
    this.vitest = vitest
    return { vitest, warm: false }
  }

  async run(opts: Omit<TernaryMutationGateOpts, "repoRoot" | "mutatorPool">): Promise<TernaryMutationRunResult> {
    const start = performance.now()
    const maxMutants = opts.maxMutants ?? 20

    if (opts.testRelPaths.length === 0 || opts.changedHunks.length === 0) {
      return {
        score: 1,
        killed: 0,
        survived: 0,
        total: 0,
        loopsGuarded: 0,
        survivingMutants: [],
        ms: Math.round(performance.now() - start),
        warm: this.runs > 0,
      }
    }

    const instrumentedByAbsPath = new Map<string, string>()
    const touchedAbsPaths: string[] = []
    const allMutants: TernaryMutantDescriptor[] = []
    let totalLoopsGuarded = 0
    let nextId = 1

    for (const hunk of opts.changedHunks) {
      if (allMutants.length >= maxMutants) break
      if (!/\.(ts|tsx|js|jsx|mts|cts)$/i.test(hunk.relPath)) continue
      if (/\.(test|spec|contract)\./i.test(hunk.relPath)) continue
      const abs = path.resolve(this.repoRoot, hunk.relPath)
      if (!existsSync(abs)) continue

      const source = readFileSync(abs, "utf8")
      const remaining = maxMutants - allMutants.length
      const res = instrumentTernaryMutants(source, hunk.relPath, hunk.ranges, {
        maxMutants: remaining,
        maxLoopIterations: opts.maxLoopIterations ?? 10_000,
        startId: nextId,
      })

      if (res.mutants.length > 0) {
        const patchedCode = res.code.replaceAll(
          "(globalThis as any).__GM",
          "((globalThis as any).__GM ?? Number(process.env.GAUNTLET_ACTIVE_MUTANT || 0))"
        )
        instrumentedByAbsPath.set(abs, patchedCode)
        touchedAbsPaths.push(abs)
        try {
          const real = realpathSync(abs)
          instrumentedByAbsPath.set(real, patchedCode)
          if (real !== abs) touchedAbsPaths.push(real)
        } catch {
          // ignore realpath error
        }
        allMutants.push(...res.mutants)
        totalLoopsGuarded += res.loopsGuarded
        nextId += res.mutants.length
      }
    }

    if (allMutants.length === 0) {
      return {
        score: 1,
        killed: 0,
        survived: 0,
        total: 0,
        loopsGuarded: 0,
        survivingMutants: [],
        ms: Math.round(performance.now() - start),
        warm: this.runs > 0,
      }
    }

    const { vitest, warm } = await this.ensureReady()
    this.runs++

    this.activeInstrumented.clear()
    for (const [k, v] of instrumentedByAbsPath.entries()) {
      this.activeInstrumented.set(k, v)
    }

    for (const abs of touchedAbsPaths) {
      try {
        vitest.invalidateFile(abs.split(path.sep).join("/"))
      } catch {
        // ignore if not yet in module graph
      }
    }
    for (const testRel of opts.testRelPaths) {
      const absTest = path.resolve(this.repoRoot, testRel)
      try {
        vitest.invalidateFile(absTest.split(path.sep).join("/"))
      } catch {
        // ignore
      }
    }

    let killed = 0
    let survived = 0
    const survivingMutants: SurvivingMutant[] = []
    const origEnv = process.env.GAUNTLET_ACTIVE_MUTANT

    try {
      const specs = await vitest.globTestSpecifications(opts.testRelPaths)
      if (specs.length === 0) {
        return {
          score: 1,
          killed: 0,
          survived: 0,
          total: 0,
          loopsGuarded: totalLoopsGuarded,
          survivingMutants: [],
          ms: Math.round(performance.now() - start),
          warm,
        }
      }

      for (const m of allMutants) {
        process.env.GAUNTLET_ACTIVE_MUTANT = String(m.id)
        await vitest.runTestSpecifications(specs, true)
        const files = vitest.state.getFiles()
        const anyFailed = files.some((f) => f.result?.state === "fail")
        if (anyFailed) {
          killed++
        } else {
          survived++
          survivingMutants.push({
            at: `${m.relPath}:${m.line}`,
            mutator: m.mutator,
            diff: m.diff,
          })
        }
      }
    } finally {
      this.activeInstrumented.clear()
      for (const abs of touchedAbsPaths) {
        try {
          vitest.invalidateFile(abs.split(path.sep).join("/"))
        } catch {
          // ignore
        }
      }
      if (origEnv === undefined) {
        delete process.env.GAUNTLET_ACTIVE_MUTANT
      } else {
        process.env.GAUNTLET_ACTIVE_MUTANT = origEnv
      }
    }

    const total = killed + survived
    return {
      score: total === 0 ? 1 : Number((killed / total).toFixed(2)),
      killed,
      survived,
      total,
      loopsGuarded: totalLoopsGuarded,
      survivingMutants,
      ms: Math.round(performance.now() - start),
      warm,
    }
  }

  async close(): Promise<void> {
    this.activeInstrumented.clear()
    if (this.vitest) {
      await this.vitest.close()
      this.vitest = null
    }
  }
}

/**
 * Runs line-scoped ternary mutation testing in memory against the repo's *existing* tests
 * (or contract tests) inside a single warm Vitest instance—no Stryker, no temp files,
 * no N× process spawning.
 */
export async function runTernaryMutationGate(
  opts: TernaryMutationGateOpts
): Promise<TernaryMutationRunResult> {
  if (opts.mutatorPool) {
    return opts.mutatorPool.run({
      changedHunks: opts.changedHunks,
      testRelPaths: opts.testRelPaths,
      maxMutants: opts.maxMutants,
      maxLoopIterations: opts.maxLoopIterations,
      mutantTimeoutMs: opts.mutantTimeoutMs,
    })
  }
  const pool = new WarmMutatorPool(opts.repoRoot, { mutantTimeoutMs: opts.mutantTimeoutMs })
  try {
    return await pool.run({
      changedHunks: opts.changedHunks,
      testRelPaths: opts.testRelPaths,
      maxMutants: opts.maxMutants,
      maxLoopIterations: opts.maxLoopIterations,
      mutantTimeoutMs: opts.mutantTimeoutMs,
    })
  } finally {
    await pool.close()
  }
}
