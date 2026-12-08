import { existsSync, readFileSync, realpathSync } from "node:fs"
import path from "node:path"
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
}

/**
 * Runs line-scoped ternary mutation testing in memory against the repo's *existing* tests
 * (or contract tests) inside a single warm Vitest instance—no Stryker, no temp files,
 * no N× process spawning.
 */
export async function runTernaryMutationGate(opts: {
  repoRoot: string
  changedHunks: ChangedFileHunks[]
  testRelPaths: string[]
  maxMutants?: number
  maxLoopIterations?: number
  mutantTimeoutMs?: number
}): Promise<TernaryMutationRunResult> {
  const start = performance.now()
  const repoRoot = path.resolve(opts.repoRoot)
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
    }
  }

  const instrumentedByAbsPath = new Map<string, string>()
  const allMutants: TernaryMutantDescriptor[] = []
  let totalLoopsGuarded = 0
  let nextId = 1

  for (const hunk of opts.changedHunks) {
    if (allMutants.length >= maxMutants) break
    if (!/\.(ts|tsx|js|jsx|mts|cts)$/i.test(hunk.relPath)) continue
    if (/\.(test|spec|contract)\./i.test(hunk.relPath)) continue
    const abs = path.resolve(repoRoot, hunk.relPath)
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
      try {
        instrumentedByAbsPath.set(realpathSync(abs), patchedCode)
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
    }
  }

  // Vite plugin injects the ternary-instrumented source strictly in memory
  const mutatorPlugin = {
    name: "gauntlet-ternary-mutator",
    enforce: "pre" as const,
    transform(_code: string, id: string) {
      const cleanId = id.split("?")[0]
      const resolved = path.resolve(cleanId)
      let instrumented = instrumentedByAbsPath.get(resolved)
      if (instrumented === undefined) {
        try {
          instrumented = instrumentedByAbsPath.get(realpathSync(resolved))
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

  // Single warm Vitest instance with in-thread execution so globalThis.__GM flips are instant
  const vitest = await createVitest(
    "test",
    {
      root: repoRoot,
      watch: false,
      run: true,
      reporters: [],
      silent: true,
      isolate: false,
      fileParallelism: false,
      pool: "threads",
      testTimeout: opts.mutantTimeoutMs ?? 3000,
      passWithNoTests: true,
    },
    {
      plugins: [mutatorPlugin],
    }
  )

  let killed = 0
  let survived = 0
  const survivingMutants: SurvivingMutant[] = []

  try {
    await vitest.standalone()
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
      }
    }

    const origEnv = process.env.GAUNTLET_ACTIVE_MUTANT

    try {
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
      if (origEnv === undefined) {
        delete process.env.GAUNTLET_ACTIVE_MUTANT
      } else {
        process.env.GAUNTLET_ACTIVE_MUTANT = origEnv
      }
    }
  } finally {
    await vitest.close()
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
  }
}
