import { execFile } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { promisify } from "node:util"
import type { LineRange } from "./diff-scope.js"
import { findExportLineRange, generateAstMutants } from "./micro-mutator.js"
import { resolveDepDir, resolveDepFile, resolveStrykerNodePath } from "./resolve-pkg.js"
import type { SurvivingMutant } from "./types.js"

const execFileAsync = promisify(execFile)

export interface MutationTargetSpec {
  relPath: string
  absPath: string
  ranges: LineRange[]
}

export interface MutationGateResult {
  score: number
  killed: number
  survived: number
  total: number
  engine: "stryker" | "ast"
  survivingMutants: SurvivingMutant[]
  ms: number
}

interface StrykerJsonReport {
  files?: Record<
    string,
    {
      mutants?: Array<{
        id?: string
        mutatorName?: string
        status?: string
        location?: { start?: { line?: number } }
        replacement?: string
      }>
    }
  >
}

async function runStrykerScoped(
  repoRoot: string,
  runDir: string,
  vitestConfigPath: string,
  targets: MutationTargetSpec[],
  timeoutMs = 60_000
): Promise<MutationGateResult | null> {
  const start = performance.now()
  const mutateEntries: string[] = []
  for (const t of targets) {
    for (const r of t.ranges) {
      mutateEntries.push(`${t.relPath}:${r.start}-${r.end}`)
    }
  }
  if (mutateEntries.length === 0) return null

  const strykerConfigPath = path.join(runDir, "stryker.config.mjs")
  const reportPath = path.join(runDir, "stryker-report.json")
  const tempDir = path.join(runDir, "stryker-tmp")
  let vitestRunnerEntry = ""
  let strykerBin = ""
  try {
    vitestRunnerEntry = resolveDepFile("@stryker-mutator/vitest-runner")
    strykerBin = path.join(resolveDepDir("@stryker-mutator/core"), "bin/stryker.js")
  } catch {
    return null
  }

  if (!existsSync(strykerBin) || !existsSync(vitestRunnerEntry)) {
    return null
  }

  const configContent = `export default {
  mutate: ${JSON.stringify(mutateEntries)},
  testRunner: "vitest",
  vitest: {
    configFile: ${JSON.stringify(vitestConfigPath)},
    related: false,
  },
  plugins: [${JSON.stringify(vitestRunnerEntry)}],
  coverageAnalysis: "all",
  reporters: ["json"],
  jsonReporter: { fileName: ${JSON.stringify(reportPath)} },
  tempDirName: ${JSON.stringify(tempDir)},
  cleanTempDir: "always",
  disableTypeChecks: true,
  concurrency: 2,
  thresholds: { break: null },
  timeoutMS: 10000,
  logLevel: "off",
  fileLogLevel: "off",
};\n`
  writeFileSync(strykerConfigPath, configContent, "utf8")

  try {
    await execFileAsync(
      process.execPath,
      [strykerBin, "run", strykerConfigPath],
      {
        cwd: repoRoot,
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
        env: {
          ...process.env,
          NODE_PATH: resolveStrykerNodePath(),
          GAUNTLET_SILENT: "1",
        },
      }
    )
  } catch {
    if (!existsSync(reportPath)) {
      return null
    }
  }

  if (!existsSync(reportPath)) return null
  const report = JSON.parse(readFileSync(reportPath, "utf8")) as StrykerJsonReport

  let killed = 0
  let survived = 0
  const survivingMutants: SurvivingMutant[] = []

  for (const [fileRel, fileData] of Object.entries(report.files ?? {})) {
    for (const m of fileData.mutants ?? []) {
      if (m.status === "Killed" || m.status === "Timeout") {
        killed++
      } else if (m.status === "Survived" || m.status === "NoCoverage") {
        survived++
        survivingMutants.push({
          at: `${fileRel}:${m.location?.start?.line ?? 0}`,
          mutator: m.mutatorName ?? "Mutator",
          diff: m.replacement ? `-> ${m.replacement.slice(0, 80)}` : "survived",
        })
      }
    }
  }

  const total = killed + survived
  if (total === 0) return null

  return {
    score: Number((killed / total).toFixed(2)),
    killed,
    survived,
    total,
    engine: "stryker",
    survivingMutants,
    ms: Math.round(performance.now() - start),
  }
}

async function runAstMutatorScoped(
  repoRoot: string,
  runDir: string,
  vitestConfigPath: string,
  targets: MutationTargetSpec[]
): Promise<MutationGateResult> {
  const start = performance.now()
  const mutantsDir = path.join(runDir, "mutants")
  mkdirSync(mutantsDir, { recursive: true })
  const vitestBin = path.join(resolveDepDir("vitest"), "vitest.mjs")

  const allMutants = targets.flatMap((t) => generateAstMutants(t.absPath, t.relPath, t.ranges, 25))
  if (allMutants.length === 0) {
    return {
      score: 1,
      killed: 0,
      survived: 0,
      total: 0,
      engine: "ast",
      survivingMutants: [],
      ms: Math.round(performance.now() - start),
    }
  }

  let killed = 0
  let survived = 0
  const survivingMutants: SurvivingMutant[] = []

  // Run mutants in small parallel batches of 4 for speed
  const batchSize = 4
  for (let i = 0; i < allMutants.length; i += batchSize) {
    const batch = allMutants.slice(i, i + batchSize)
    await Promise.all(
      batch.map(async (m) => {
        const mutantFile = path.join(mutantsDir, `${m.id}.ts`)
        writeFileSync(mutantFile, m.mutatedSource, "utf8")
        try {
          await execFileAsync(
            process.execPath,
            [vitestBin, "run", "--config", vitestConfigPath],
            {
              cwd: repoRoot,
              timeout: 15_000,
              env: {
                ...process.env,
                GAUNTLET_MUTANT_TARGET: path.join(repoRoot, m.relPath),
                GAUNTLET_MUTANT_SOURCE: mutantFile,
                GAUNTLET_SKIP_ORACLE: "1",
              },
            }
          )
          // Exit code 0 means all contract invariants still passed -> mutant SURVIVED
          survived++
          survivingMutants.push({
            at: `${m.relPath}:${m.line}`,
            mutator: m.mutator,
            diff: m.diff,
          })
        } catch {
          // Non-zero exit means contract invariants caught the mutant -> mutant KILLED
          killed++
        }
      })
    )
  }

  const total = killed + survived
  return {
    score: total === 0 ? 1 : Number((killed / total).toFixed(2)),
    killed,
    survived,
    total,
    engine: "ast",
    survivingMutants,
    ms: Math.round(performance.now() - start),
  }
}

export function buildMutationTargets(
  repoRoot: string,
  specs: Array<{ targetRelPath: string; exportName: string; changedRanges?: LineRange[] }>
): MutationTargetSpec[] {
  const byFile = new Map<string, LineRange[]>()
  for (const s of specs) {
    const absPath = path.join(repoRoot, s.targetRelPath)
    if (!existsSync(absPath)) continue
    let ranges = s.changedRanges && s.changedRanges.length > 0 ? s.changedRanges : []
    if (ranges.length === 0) {
      const fnRange = findExportLineRange(absPath, s.exportName)
      if (fnRange) ranges = [fnRange]
    }
    if (ranges.length === 0) continue
    if (!byFile.has(s.targetRelPath)) byFile.set(s.targetRelPath, [])
    byFile.get(s.targetRelPath)!.push(...ranges)
  }

  return Array.from(byFile.entries()).map(([relPath, ranges]) => ({
    relPath,
    absPath: path.join(repoRoot, relPath),
    ranges,
  }))
}

export async function runMutationGate(
  repoRoot: string,
  runDir: string,
  vitestConfigPath: string,
  targets: MutationTargetSpec[],
  mode: "auto" | "stryker" | "ast" = "auto"
): Promise<MutationGateResult> {
  if (targets.length === 0) {
    return {
      score: 1,
      killed: 0,
      survived: 0,
      total: 0,
      engine: mode === "stryker" ? "stryker" : "ast",
      survivingMutants: [],
      ms: 0,
    }
  }

  if (mode === "stryker" || mode === "auto") {
    const strykerResult = await runStrykerScoped(repoRoot, runDir, vitestConfigPath, targets, 55_000)
    if (strykerResult) return strykerResult
    if (mode === "stryker") {
      throw new Error("Stryker failed to produce a mutation report for the scoped lines.")
    }
  }

  return runAstMutatorScoped(repoRoot, runDir, vitestConfigPath, targets)
}
