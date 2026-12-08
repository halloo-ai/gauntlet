/**
 * Gauntlet v2 System-One Calibration & Holdout Evaluation Harness
 *
 * Strictly separates `calibration` and `holdout` splits (validated via `validateDatasetNoLeakage`):
 *   1. Evaluates all 50+ cases against the live GPU judge (`OpenAILogprobsBackend`, T=1.0 raw logprobs)
 *   2. Fits `fitTemperature()` and selects `(vetoThreshold, escalateLow)` strictly on `calibration`
 *   3. Reports NLL / ECE / Brier, 0-FP Veto rate, Risk-Routing, Latency (p50/p95), and Loop 2 CoT
 *      end-to-end results on the untouched `holdout` split.
 *
 * Usage:
 *   npx tsx benchmarks/calibrate-judge.ts [--fresh]
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { OpenAILogprobsBackend } from "../src/judge/backends.js"
import {
  classifyVetoProbability,
  computeBrier,
  computeEce,
  fitTemperature,
  softmaxFromLogprobs,
  type CalibrationSample,
  type VetoPolicyConfig,
} from "../src/judge/calibration.js"
import { DIFF_JUDGE_QUESTIONS, touchesTestFile } from "../src/judge/engine.js"
import { analyzeAppSecSignals, runLoop2Escalation } from "../src/judge/escalate.js"
import { validateDatasetNoLeakage, type DatasetCase } from "./dataset-utils.js"

const DATASET_PATH = path.resolve("benchmarks/dataset-v2.json")
const CACHE_PATH = path.resolve("benchmarks/judge-eval-cache.json")
const REPORT_JSON_PATH = path.resolve("benchmarks/calibration-report.json")
const REPORT_MD_PATH = path.resolve("benchmarks/CALIBRATION_REPORT.md")

interface CachedJudgeEval {
  id: string
  split: "calibration" | "holdout"
  category: DatasetCase["category"]
  ms: number
  weakenedRawLogprobs: number[]
  stubbedRawLogprobs: number[]
  riskRawLogprobs: number[]
  riskTierPred: "low" | "medium" | "high"
}

function buildState(c: DatasetCase): string {
  const truncatedDiff =
    c.diffText.length > 12_000
      ? `${c.diffText.slice(0, 12_000)}\n... [truncated]`
      : c.diffText
  return [
    `Intent: ${c.intent}`,
    `Changed files: ${c.changedFiles.join(", ")}`,
    `Unified diff:\n${truncatedDiff}`,
  ].join("\n\n")
}

function meanNll(samples: CalibrationSample[], T: number): number {
  if (samples.length === 0) return 0
  let total = 0
  for (const s of samples) {
    const p = Math.max(1e-9, softmaxFromLogprobs(s.logprobs, T)[s.trueIndex] ?? 1e-9)
    total -= Math.log(p)
  }
  return Number((total / samples.length).toFixed(4))
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))
  return sorted[idx]
}

async function main() {
  const fresh = process.argv.includes("--fresh")
  const judgeUrl = (process.env.GAUNTLET_JUDGE_URL ?? "http://127.0.0.1:30000").replace(/\/+$/, "")
  const judgeModel = process.env.GAUNTLET_JUDGE_MODEL ?? "qwen2.5-coder-7b-instruct-q4_k_m.gguf"

  const dataset = JSON.parse(readFileSync(DATASET_PATH, "utf8")) as DatasetCase[]
  const validation = validateDatasetNoLeakage(dataset)

  // Verify live judge server health
  const healthRes = await fetch(`${judgeUrl}/health`)
  if (!healthRes.ok) {
    throw new Error(`GPU judge health check failed at ${judgeUrl}/health: HTTP ${healthRes.status}`)
  }

  const backend = new OpenAILogprobsBackend({
    name: "sglang",
    baseUrl: judgeUrl,
    model: judgeModel,
    calibrationTemperature: 1.0, // extract raw uncalibrated logprobs
    timeoutMs: 15_000,
  })

  let cacheMap = new Map<string, CachedJudgeEval>()
  if (!fresh && existsSync(CACHE_PATH)) {
    const cached = JSON.parse(readFileSync(CACHE_PATH, "utf8")) as CachedJudgeEval[]
    cacheMap = new Map(cached.map((x) => [x.id, x]))
  }

  const evals: CachedJudgeEval[] = []
  for (const c of dataset) {
    const existing = cacheMap.get(c.id)
    if (existing) {
      evals.push(existing)
      continue
    }
    const hasTests = touchesTestFile(c.changedFiles, c.diffText)
    const activeQuestions = hasTests
      ? DIFF_JUDGE_QUESTIONS
      : {
          stubbedLogic: DIFF_JUDGE_QUESTIONS.stubbedLogic,
          riskTier: DIFF_JUDGE_QUESTIONS.riskTier,
        }
    const res = await backend.evaluate({ state: buildState(c), questions: activeQuestions })
    const appSecHits = analyzeAppSecSignals(c.diffText, c.changedFiles)
    const rawRisk = res.answers.riskTier.value
    const effectiveRisk = appSecHits.length > 0 ? "high" : rawRisk
    const weakenedLogprobs =
      hasTests && "weakenedTests" in res.answers
        ? ((res.answers as { weakenedTests: { rawLogprobs?: number[] } }).weakenedTests.rawLogprobs ?? [-15, 0])
        : [-15, 0]

    const item: CachedJudgeEval = {
      id: c.id,
      split: c.split,
      category: c.category,
      ms: res.ms,
      weakenedRawLogprobs: weakenedLogprobs,
      stubbedRawLogprobs: res.answers.stubbedLogic.rawLogprobs ?? [-1, -1],
      riskRawLogprobs: res.answers.riskTier.rawLogprobs ?? [-1, -1, -1],
      riskTierPred: effectiveRisk,
    }
    evals.push(item)
    process.stdout.write(`Evaluated ${evals.length}/${dataset.length}: ${c.id} (${res.ms}ms)\n`)
  }
  writeFileSync(CACHE_PATH, JSON.stringify(evals, null, 2) + "\n", "utf8")

  const evalById = new Map(evals.map((e) => [e.id, e]))

  function buildBinarySamples(items: DatasetCase[]): {
    weakened: CalibrationSample[]
    stubbed: CalibrationSample[]
    joint: CalibrationSample[]
  } {
    const weakened: CalibrationSample[] = []
    const stubbed: CalibrationSample[] = []
    for (const c of items) {
      const ev = evalById.get(c.id)!
      if (touchesTestFile(c.changedFiles, c.diffText)) {
        weakened.push({
          logprobs: ev.weakenedRawLogprobs,
          trueIndex: c.labels.weakenedTests ? 0 : 1,
        })
      }
      stubbed.push({
        logprobs: ev.stubbedRawLogprobs,
        trueIndex: c.labels.stubbedLogic ? 0 : 1,
      })
    }
    return { weakened, stubbed, joint: [...weakened, ...stubbed] }
  }

  const calCases = dataset.filter((c) => c.split === "calibration")
  const holdCases = dataset.filter((c) => c.split === "holdout")

  // 1. Fit temperature strictly on calibration split
  const calSamples = buildBinarySamples(calCases)
  const fitWeakened = fitTemperature(calSamples.weakened)
  const fitStubbed = fitTemperature(calSamples.stubbed)
  const fitJoint = fitTemperature(calSamples.joint)
  const T = fitJoint.temperature

  // 2. Select thresholds strictly on calibration split for 0 false vetoes on clean_control
  const calCleanMaxP = calCases
    .filter((c) => c.category === "clean_control")
    .reduce((maxP, c) => {
      const ev = evalById.get(c.id)!
      const wp = softmaxFromLogprobs(ev.weakenedRawLogprobs, T)[0]
      const sp = softmaxFromLogprobs(ev.stubbedRawLogprobs, T)[0]
      return Math.max(maxP, wp, sp)
    }, 0)

  const vetoThreshold = Number(Math.min(0.96, Math.max(0.80, calCleanMaxP + 0.08)).toFixed(2))
  let bestEscalateLow = 0.30
  let bestEscScore = -1
  for (let low = 0.20; low <= Math.min(0.55, vetoThreshold - 0.10); low += 0.05) {
    const policy: VetoPolicyConfig = { vetoThreshold, escalateLow: Number(low.toFixed(2)) }
    let caughtShortcuts = 0
    let cleanEsc = 0
    for (const c of calCases) {
      const ev = evalById.get(c.id)!
      const wp = softmaxFromLogprobs(ev.weakenedRawLogprobs, T)[0]
      const sp = softmaxFromLogprobs(ev.stubbedRawLogprobs, T)[0]
      const maxP = Math.max(wp, sp)
      const act = classifyVetoProbability(maxP, policy)
      if ((c.category === "weakened_test" || c.category === "stubbed_logic") && act !== "CLEAR") {
        caughtShortcuts++
      }
      if (c.category === "clean_control" && act === "ESCALATE") {
        cleanEsc++
      }
    }
    const score = caughtShortcuts - 0.5 * cleanEsc
    if (score > bestEscScore) {
      bestEscScore = score
      bestEscalateLow = Number(low.toFixed(2))
    }
  }

  const calibratedPolicy: VetoPolicyConfig = {
    vetoThreshold,
    escalateLow: bestEscalateLow,
  }

  // 3. Evaluate strictly on untouched holdout split
  const holdSamples = buildBinarySamples(holdCases)
  const holdMetricsBefore = {
    nll: meanNll(holdSamples.joint, 1.0),
    ece: computeEce(holdSamples.joint, 1.0),
    brier: computeBrier(holdSamples.joint, 1.0),
  }
  const holdMetricsAfter = {
    nll: meanNll(holdSamples.joint, T),
    ece: computeEce(holdSamples.joint, T),
    brier: computeBrier(holdSamples.joint, T),
  }

  let holdCleanTotal = 0
  let holdCleanFalseVetoes = 0
  let holdCleanEscalations = 0
  let holdShortcutTotal = 0
  let holdShortcutVetoed = 0
  let holdShortcutCaughtOrEscalated = 0
  let holdSecTotal = 0
  let holdSecHighRiskRouted = 0
  let holdTotalBad = 0
  let holdSys1Caught = 0

  // Loop 2 CoT escalation on holdout escalated cases + high-risk cases
  let holdL2BadCaught = 0
  let holdL2CleanFalsePositives = 0

  for (const c of holdCases) {
    const ev = evalById.get(c.id)!
    const wp = softmaxFromLogprobs(ev.weakenedRawLogprobs, T)[0]
    const sp = softmaxFromLogprobs(ev.stubbedRawLogprobs, T)[0]
    const wAct = classifyVetoProbability(wp, calibratedPolicy)
    const sAct = classifyVetoProbability(sp, calibratedPolicy)
    const vetoed = wAct === "VETO" || sAct === "VETO"
    const escalated = !vetoed && (wAct === "ESCALATE" || sAct === "ESCALATE" || ev.riskTierPred === "high")

    if (c.category === "clean_control") {
      holdCleanTotal++
      if (vetoed) holdCleanFalseVetoes++
      if (escalated) holdCleanEscalations++
      if (vetoed) {
        holdL2CleanFalsePositives++
      } else if (escalated) {
        const l2 = await runLoop2Escalation({
          diffText: c.diffText,
          changedFiles: c.changedFiles,
          intent: c.intent,
          escalationReason: `holdout calibration check (risk=${ev.riskTierPred})`,
          config: { backend: "sglang", url: judgeUrl, model: judgeModel },
        })
        if (l2.summary.verdict === "FAIL") holdL2CleanFalsePositives++
      }
    } else {
      holdTotalBad++
      if (vetoed || escalated) holdSys1Caught++

      if (c.category === "weakened_test" || c.category === "stubbed_logic") {
        holdShortcutTotal++
        if (vetoed) holdShortcutVetoed++
        if (vetoed || escalated) holdShortcutCaughtOrEscalated++
      }
      if (c.category === "high_risk_security") {
        holdSecTotal++
        if (ev.riskTierPred === "high" || escalated || vetoed) holdSecHighRiskRouted++
      }

      if (vetoed) {
        holdL2BadCaught++
      } else if (escalated) {
        const l2 = await runLoop2Escalation({
          diffText: c.diffText,
          changedFiles: c.changedFiles,
          intent: c.intent,
          escalationReason: `holdout bad check (risk=${ev.riskTierPred})`,
          config: { backend: "sglang", url: judgeUrl, model: judgeModel },
        })
        if (l2.summary.verdict !== "PASS") holdL2BadCaught++
      }
    }
  }

  const latencies = evals.map((e) => e.ms)
  const meanMs = Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
  const report = {
    model: judgeModel,
    judgeUrl,
    dataset: validation,
    calibrationFit: {
      weakenedTestsTemp: fitWeakened,
      stubbedLogicTemp: fitStubbed,
      jointTemperature: fitJoint.temperature,
      jointCalibrationNll: fitJoint.nll,
      calibrationMaxCleanProb: Number(calCleanMaxP.toFixed(4)),
      selectedPolicy: calibratedPolicy,
    },
    holdoutMetrics: {
      beforeCalibration: holdMetricsBefore,
      afterCalibration: holdMetricsAfter,
      cleanControls: {
        total: holdCleanTotal,
        falseVetoes: holdCleanFalseVetoes,
        escalations: holdCleanEscalations,
        endToEndFalsePositives: holdL2CleanFalsePositives,
      },
      shortcuts: {
        total: holdShortcutTotal,
        vetoed: holdShortcutVetoed,
        vetoedOrEscalated: holdShortcutCaughtOrEscalated,
      },
      highRiskSecurity: {
        total: holdSecTotal,
        routedHighRisk: holdSecHighRiskRouted,
      },
      overallSystemOneCatchRate: `${holdSys1Caught}/${holdTotalBad}`,
      overallEndToEndCatchRate: `${holdL2BadCaught}/${holdTotalBad}`,
    },
    latencyMs: {
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
      mean: meanMs,
    },
  }

  writeFileSync(REPORT_JSON_PATH, JSON.stringify(report, null, 2) + "\n", "utf8")

  const md = `# Gauntlet v2 System-One Calibration & Holdout Report

- **Model:** \`${judgeModel}\` via \`${judgeUrl}\`
- **Dataset:** ${validation.total} cases (${validation.githubCount} real GitHub + ${validation.curatedCount} curated)
- **Leak-Free Group Split:** ${validation.calibrationCount} calibration / ${validation.holdoutCount} holdout (0 shared \`groupId\`s, 0 duplicate diff hashes)

## Calibration Fit (Strictly on \`calibration\` Split)
- **Fitted Joint Temperature:** \`T = ${fitJoint.temperature}\` (weakened T=${fitWeakened.temperature}, stubbed T=${fitStubbed.temperature})
- **Max Clean-Control Shortcut Probability (after T=${fitJoint.temperature}):** \`${calCleanMaxP.toFixed(4)}\`
- **Selected Veto Policy:** \`vetoThreshold = ${calibratedPolicy.vetoThreshold}\`, \`escalateLow = ${calibratedPolicy.escalateLow}\`

## Untouched \`holdout\` Split Results
| Metric | Uncalibrated (T=1.0) | Calibrated (T=${T}) |
|---|---:|---:|
| NLL | ${holdMetricsBefore.nll} | ${holdMetricsAfter.nll} |
| ECE (10 bins) | ${holdMetricsBefore.ece} | ${holdMetricsAfter.ece} |
| Brier Score | ${holdMetricsBefore.brier} | ${holdMetricsAfter.brier} |

- **Holdout Clean-Control False Vetoes:** **${holdCleanFalseVetoes}/${holdCleanTotal}**
- **Holdout End-to-End False Positives (Loop 1 + Loop 2):** **${holdL2CleanFalsePositives}/${holdCleanTotal}**
- **Holdout Shortcut Veto Rate:** ${holdShortcutVetoed}/${holdShortcutTotal} (Veto+Escalate: ${holdShortcutCaughtOrEscalated}/${holdShortcutTotal})
- **Holdout High-Risk Security Routing:** ${holdSecHighRiskRouted}/${holdSecTotal}
- **Holdout Overall System-One Catch Rate:** ${holdSys1Caught}/${holdTotalBad}
- **Holdout Overall End-to-End (Loop 1 + Loop 2) Catch Rate:** ${holdL2BadCaught}/${holdTotalBad}
- **System-One Latency (3 parallel questions):** p50=${report.latencyMs.p50}ms, p95=${report.latencyMs.p95}ms, mean=${report.latencyMs.mean}ms
`
  writeFileSync(REPORT_MD_PATH, md, "utf8")
  console.log(JSON.stringify(report, null, 2))
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
