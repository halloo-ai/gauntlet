import type { JudgeGateSummary, ZeroConfigFailure } from "../daemon/protocol.js"
import {
  OpenAILogprobsBackend,
  MlxSidecarBackend,
  HeuristicJudgeBackend,
  type DecisionBackend,
} from "./backends.js"
import {
  classifyVetoProbability,
  DEFAULT_VETO_POLICY,
  type VetoPolicyConfig,
} from "./calibration.js"
import { choice, noul } from "./primitives.js"

export interface JudgeEngineConfig {
  backend?: "sglang" | "mlx" | "openai-compat" | "jev" | "auto" | "heuristic"
  url?: string
  model?: string
  apiKey?: string
  calibrationTemperature?: number
  policy?: VetoPolicyConfig
}

/**
 * Creates a pluggable System-One decision backend.
 * Resolution order in `auto` mode:
 *   1. `GAUNTLET_JUDGE_URL` (SGLang / vLLM on RTX 3060 Ti or CI GPU)
 *   2. `GAUNTLET_MLX_URL` (Apple Silicon MLX sidecar on MacBook M2)
 *   3. `HeuristicJudgeBackend` (zero-dependency offline fallback)
 */
export function createJudgeBackend(config: JudgeEngineConfig = {}): DecisionBackend {
  const mode = config.backend ?? "auto"
  const envJudgeUrl = config.url ?? process.env.GAUNTLET_JUDGE_URL
  const envMlxUrl = process.env.GAUNTLET_MLX_URL
  const envModel = config.model ?? process.env.GAUNTLET_JUDGE_MODEL

  if (mode === "heuristic") {
    return new HeuristicJudgeBackend()
  }

  if (mode === "mlx" || (mode === "auto" && !envJudgeUrl && envMlxUrl)) {
    return new MlxSidecarBackend({
      baseUrl: config.url ?? envMlxUrl ?? "http://127.0.0.1:8765",
      model: envModel ?? "mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit",
      calibrationTemperature: config.calibrationTemperature,
    })
  }

  if (mode === "sglang" || mode === "openai-compat" || (mode === "auto" && envJudgeUrl)) {
    return new OpenAILogprobsBackend({
      name: mode === "openai-compat" ? "openai-compat" : "sglang",
      baseUrl: envJudgeUrl ?? "http://127.0.0.1:30000",
      model: envModel ?? "Qwen/Qwen2.5-Coder-7B-Instruct-AWQ",
      apiKey: config.apiKey ?? process.env.GAUNTLET_JUDGE_API_KEY,
      calibrationTemperature: config.calibrationTemperature,
    })
  }

  return new HeuristicJudgeBackend()
}

export interface DiffJudgeInput {
  diffText: string
  changedFiles: string[]
  intent?: string
  config?: JudgeEngineConfig
}

export interface DiffJudgeOutcome {
  summary: JudgeGateSummary
  failures: ZeroConfigFailure[]
}

/**
 * Runs the standard Gauntlet System-One Veto & Risk-Routing gates on a git diff.
 * Never rubber-stamps PASS on its own: only emits VETO (`AGENT_SHORTCUT`) or ESCALATE signals.
 */
export async function runDiffJudgeGates(input: DiffJudgeInput): Promise<DiffJudgeOutcome> {
  const policy = input.config?.policy ?? DEFAULT_VETO_POLICY
  const primaryBackend = createJudgeBackend(input.config)

  const truncatedDiff =
    input.diffText.length > 12_000
      ? `${input.diffText.slice(0, 12_000)}\n... [truncated ${input.diffText.length - 12_000} chars]`
      : input.diffText

  const state = [
    input.intent ? `Intent: ${input.intent}` : "",
    `Changed files: ${input.changedFiles.join(", ")}`,
    `Unified diff:\n${truncatedDiff}`,
  ]
    .filter(Boolean)
    .join("\n\n")

  const questions = {
    weakenedTests: noul(
      "Did this diff delete, skip, loosen, or mock away existing test assertions to make tests pass?"
    ),
    stubbedLogic: noul(
      "Did this diff introduce hardcoded fallback values, TODO stubs, or empty/swallowed catch blocks?"
    ),
    riskTier: choice("What is the highest risk boundary touched by this diff?", {
      low: "Pure refactor, formatting, comments, types, or isolated pure helper",
      medium: "Business logic, API handler, state management, or UI component",
      high: "Auth/RBAC, multi-tenant query, DB migration, payments, or secrets",
    }),
  }

  let evalRes
  try {
    evalRes = await primaryBackend.evaluate({ state, questions })
  } catch {
    // Graceful fallback to offline heuristic if local SGLang/MLX server is not running
    const fallback = new HeuristicJudgeBackend()
    evalRes = await fallback.evaluate({ state, questions })
  }

  const weakenedP = evalRes.answers.weakenedTests.probability
  const stubbedP = evalRes.answers.stubbedLogic.probability
  const riskTier = evalRes.answers.riskTier.value

  const weakenedAction = classifyVetoProbability(weakenedP, policy)
  const stubbedAction = classifyVetoProbability(stubbedP, policy)

  const failures: ZeroConfigFailure[] = []
  let vetoed = false
  let escalated = false
  const escalationReasons: string[] = []

  if (weakenedAction === "VETO") {
    vetoed = true
    failures.push({
      id: "j-01",
      kind: "AGENT_SHORTCUT",
      at: input.changedFiles[0] ?? "diff",
      rule: "judge.weakened_tests",
      confidence: weakenedP,
      hint: "System-One judge flagged deleted, skipped, or weakened test assertions in the diff.",
    })
  } else if (weakenedAction === "ESCALATE") {
    escalated = true
    escalationReasons.push(`weakenedTests uncertain (p=${weakenedP})`)
  }

  if (stubbedAction === "VETO") {
    vetoed = true
    failures.push({
      id: "j-02",
      kind: "AGENT_SHORTCUT",
      at: input.changedFiles[0] ?? "diff",
      rule: "judge.stubbed_logic",
      confidence: stubbedP,
      hint: "System-One judge flagged hardcoded fallback returns, stubs, or swallowed errors in the diff.",
    })
  } else if (stubbedAction === "ESCALATE") {
    escalated = true
    escalationReasons.push(`stubbedLogic uncertain (p=${stubbedP})`)
  }

  if (riskTier === "high") {
    escalated = true
    escalationReasons.push("high-risk boundary touched (auth/DB/payments/multi-tenant)")
  }

  return {
    summary: {
      backend: `${evalRes.backend}:${evalRes.model}`,
      ms: evalRes.ms,
      risk_tier: riskTier,
      weakened_tests_p: weakenedP,
      stubbed_logic_p: stubbedP,
      vetoed,
      escalated,
      ...(escalationReasons.length > 0 ? { escalation_reason: escalationReasons.join("; ") } : {}),
    },
    failures,
  }
}
