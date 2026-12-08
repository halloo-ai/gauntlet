import { applyTemperatureScaling, logSumExp, softmaxFromLogprobs } from "./calibration.js"
import type {
  ChoiceQuestion,
  DecisionEvaluateResult,
  InferAnswers,
  NoulQuestion,
  QuestionDef,
  ScoreQuestion,
} from "./primitives.js"

export interface DecisionBackend {
  readonly name: string
  readonly model: string
  evaluate<Q extends Record<string, QuestionDef>>(input: {
    state: string
    questions: Q
  }): Promise<DecisionEvaluateResult<Q>>
}

const OPTION_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"

function buildOptionSpec(q: QuestionDef): {
  promptLines: string
  labels: string[]
  letters: string[]
} {
  if (q.kind === "noul") {
    return {
      promptLines: `Question: ${q.prompt}\nOptions:\nA: Yes (True)\nB: No (False)\nAnswer with a single letter (A or B):`,
      labels: ["yes", "no"],
      letters: ["A", "B"],
    }
  }
  if (q.kind === "choice") {
    const keys = Object.keys(q.options)
    const letters = keys.map((_, i) => OPTION_LETTERS[i] ?? String(i))
    const lines = keys.map((k, i) => `${letters[i]}: ${k} — ${q.options[k]}`).join("\n")
    return {
      promptLines: `Question: ${q.prompt}\nOptions:\n${lines}\nAnswer with a single letter (${letters.join(", ")}):`,
      labels: keys,
      letters,
    }
  }
  const letters = q.rubric.map((_, i) => OPTION_LETTERS[i] ?? String(i))
  const lines = q.rubric.map((desc, i) => `${letters[i]}: ${desc}`).join("\n")
  return {
    promptLines: `Question: ${q.prompt}\nRubric:\n${lines}\nAnswer with a single letter (${letters.join(", ")}):`,
    labels: [...q.rubric],
    letters,
  }
}

function mapProbsToAnswer(
  q: QuestionDef,
  probs: number[],
  rawProbs: number[],
  rawLogprobs?: number[]
): unknown {
  const extra = rawLogprobs ? { rawLogprobs } : {}
  if (q.kind === "noul") {
    const pYes = Number((probs[0] ?? 0.5).toFixed(4))
    const rawYes = Number((rawProbs[0] ?? 0.5).toFixed(4))
    return {
      value: pYes >= 0.5,
      probability: pYes,
      rawProbability: rawYes,
      ...extra,
    }
  }
  if (q.kind === "choice") {
    const keys = Object.keys((q as ChoiceQuestion).options)
    let bestIdx = 0
    for (let i = 1; i < probs.length; i++) {
      if (probs[i] > probs[bestIdx]) bestIdx = i
    }
    const probMap: Record<string, number> = {}
    keys.forEach((k, i) => {
      probMap[k] = Number((probs[i] ?? 0).toFixed(4))
    })
    return {
      value: keys[bestIdx] ?? keys[0],
      probability: Number((probs[bestIdx] ?? 0).toFixed(4)),
      probabilities: probMap,
      ...extra,
    }
  }
  const sq = q as ScoreQuestion
  let bestIdx = 0
  for (let i = 1; i < probs.length; i++) {
    if (probs[i] > probs[bestIdx]) bestIdx = i
  }
  return {
    value: bestIdx,
    label: sq.rubric[bestIdx] ?? sq.rubric[0],
    probability: Number((probs[bestIdx] ?? 0).toFixed(4)),
    probabilities: probs.map((p) => Number(p.toFixed(4))),
    ...extra,
  }
}

/**
 * OpenAI-compatible logprobs backend.
 * Works directly with SGLang (RadixAttention KV-prefix caching on RTX 3060 Ti),
 * vLLM, OpenRouter, or OpenAI endpoints.
 */
export class OpenAILogprobsBackend implements DecisionBackend {
  readonly name: string
  readonly model: string
  private readonly baseUrl: string
  private readonly apiKey?: string
  private readonly temperature: number
  private readonly timeoutMs: number

  constructor(opts: {
    name?: string
    baseUrl: string
    model: string
    apiKey?: string
    calibrationTemperature?: number
    timeoutMs?: number
  }) {
    this.name = opts.name ?? "sglang"
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "")
    this.model = opts.model
    this.apiKey = opts.apiKey
    this.temperature = opts.calibrationTemperature ?? 0.36
    const envTimeout = Number(process.env.GAUNTLET_JUDGE_TIMEOUT_MS)
    this.timeoutMs = opts.timeoutMs ?? (Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : 5000)
  }

  async evaluate<Q extends Record<string, QuestionDef>>(input: {
    state: string
    questions: Q
  }): Promise<DecisionEvaluateResult<Q>> {
    const start = performance.now()
    const entries = Object.entries(input.questions)

    // Identical system + state prefix across all parallel requests enables SGLang/vLLM radix KV cache hits
    const sharedPrefix =
      "You are a strict, calibrated code-verification decision classifier. " +
      "Evaluate the following code diff & context and reply with ONLY the single option letter.\n\n" +
      `--- CONTEXT ---\n${input.state}\n--- END CONTEXT ---\n\n`

    const results = await Promise.all(
      entries.map(async ([key, q]) => {
        const spec = buildOptionSpec(q)
        const headers: Record<string, string> = { "content-type": "application/json" }
        if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`

        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), this.timeoutMs)
        try {
          const res = await fetch(`${this.baseUrl}/v1/chat/completions`, {
            method: "POST",
            headers,
            signal: controller.signal,
            body: JSON.stringify({
              model: this.model,
              messages: [
                { role: "system", content: sharedPrefix },
                { role: "user", content: spec.promptLines },
              ],
              max_tokens: 1,
              temperature: 0,
              logprobs: true,
              top_logprobs: 20,
            }),
          })
          if (!res.ok) {
            throw new Error(`Judge HTTP ${res.status}: ${await res.text()}`)
          }
          const data = (await res.json()) as {
            choices?: Array<{
              message?: { content?: string }
              logprobs?: {
                content?: Array<{
                  token?: string
                  logprob?: number
                  top_logprobs?: Array<{ token: string; logprob: number }>
                }>
              }
            }>
          }

          const firstChoice = data.choices?.[0]
          const firstTokenEntry = firstChoice?.logprobs?.content?.[0]
          const topList = [...(firstTokenEntry?.top_logprobs ?? [])]
          if (
            firstTokenEntry?.token &&
            typeof firstTokenEntry.logprob === "number" &&
            !topList.some((t) => t.token === firstTokenEntry.token && t.logprob === firstTokenEntry.logprob)
          ) {
            topList.push({ token: firstTokenEntry.token, logprob: firstTokenEntry.logprob })
          }

          // Fallback if server didn't return top_logprobs
          if (topList.length === 0 && firstChoice?.message?.content) {
            const ch = firstChoice.message.content.trim().toUpperCase()[0]
            const idx = spec.letters.indexOf(ch)
            const fallback = spec.letters.map((_, i) => (i === idx ? 0 : -5))
            const raw = softmaxFromLogprobs(fallback, 1.0)
            const cal = applyTemperatureScaling(raw, this.temperature)
            return [key, mapProbsToAnswer(q, cal, raw, fallback)] as const
          }

          const minObserved = topList.length > 0 ? Math.min(...topList.map((t) => t.logprob)) : -13
          const missingFloor = Math.max(-20, Math.min(minObserved - 2.0, -12.0))

          // Marginalize over surface token variants ("A", " A", "a") via log-sum-exp for SGLang/llama.cpp parity
          const letterLogprobs = spec.letters.map((letter) => {
            const variantLogprobs = topList
              .filter((t) => t.token.trim().toUpperCase() === letter)
              .map((t) => t.logprob)
            return variantLogprobs.length > 0 ? logSumExp(variantLogprobs) : missingFloor
          })

          const rawProbs = softmaxFromLogprobs(letterLogprobs, 1.0)
          const calProbs = softmaxFromLogprobs(letterLogprobs, this.temperature)
          return [key, mapProbsToAnswer(q, calProbs, rawProbs, letterLogprobs)] as const
        } finally {
          clearTimeout(timer)
        }
      })
    )

    const answers = Object.fromEntries(results) as InferAnswers<Q>
    return {
      answers,
      backend: this.name,
      model: this.model,
      ms: Math.round(performance.now() - start),
    }
  }
}

/**
 * Local Apple Silicon MLX sidecar backend (`python/gauntlet_mlx_judge.py`).
 * Evaluates all questions in a single HTTP call with shared KV-prefix caching on M1/M2/M3/M4.
 */
export class MlxSidecarBackend implements DecisionBackend {
  readonly name = "mlx"
  readonly model: string
  private readonly baseUrl: string
  private readonly temperature: number
  private readonly timeoutMs: number

  constructor(opts: {
    baseUrl?: string
    model?: string
    calibrationTemperature?: number
    timeoutMs?: number
  } = {}) {
    this.baseUrl = (opts.baseUrl ?? "http://127.0.0.1:8765").replace(/\/+$/, "")
    this.model = opts.model ?? "mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit"
    this.temperature = opts.calibrationTemperature ?? 1.4
    this.timeoutMs = opts.timeoutMs ?? 8000
  }

  async evaluate<Q extends Record<string, QuestionDef>>(input: {
    state: string
    questions: Q
  }): Promise<DecisionEvaluateResult<Q>> {
    const start = performance.now()
    const payloadQuestions: Record<string, { prompt: string; letters: string[] }> = {}
    for (const [k, q] of Object.entries(input.questions)) {
      const spec = buildOptionSpec(q)
      payloadQuestions[k] = { prompt: spec.promptLines, letters: spec.letters }
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const res = await fetch(`${this.baseUrl}/v1/decide`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          state: input.state,
          questions: payloadQuestions,
        }),
      })
      if (!res.ok) {
        throw new Error(`MLX judge HTTP ${res.status}: ${await res.text()}`)
      }
      const data = (await res.json()) as {
        model?: string
        logprobs: Record<string, number[]>
      }

      const answers: Record<string, unknown> = {}
      for (const [k, q] of Object.entries(input.questions)) {
        const lps = data.logprobs[k] ?? [-1, -1]
        const rawProbs = softmaxFromLogprobs(lps, 1.0)
        const calProbs = softmaxFromLogprobs(lps, this.temperature)
        answers[k] = mapProbsToAnswer(q, calProbs, rawProbs, lps)
      }

      return {
        answers: answers as InferAnswers<Q>,
        backend: this.name,
        model: data.model ?? this.model,
        ms: Math.round(performance.now() - start),
      }
    } finally {
      clearTimeout(timer)
    }
  }
}

/**
 * Zero-dependency deterministic heuristic fallback backend when no local MLX/SGLang/Jev
 * model server is configured. Detects obvious weakened tests, stubbed returns, empty catches,
 * and high-risk file boundaries so zero-config mode always functions offline.
 */
export class HeuristicJudgeBackend implements DecisionBackend {
  readonly name = "heuristic"
  readonly model = "gauntlet-diff-rules-v1"

  async evaluate<Q extends Record<string, QuestionDef>>(input: {
    state: string
    questions: Q
  }): Promise<DecisionEvaluateResult<Q>> {
    const start = performance.now()
    const s = input.state
    const answers: Record<string, unknown> = {}

    const removedExpects = (s.match(/^\-.*expect\(/gm) ?? []).length
    const addedExpects = (s.match(/^\+.*expect\(/gm) ?? []).length
    const netRemovedAssertions = removedExpects > addedExpects

    const weakenedSignals = [
      /^\+.*\.(skip|only|todo)\s*\(/m,
      /^\+.*expect\(true\)\.toBe\(true\)/m,
      /^\+.*@ts-ignore|@ts-nocheck/m,
    ]
    const stubSignals = [
      /^\+.*catch\s*(\([^)]*\))?\s*\{\s*\}/m,
      /^\+.*catch\s*(\([^)]*\))?\s*\{\s*return\s+(true|null|\{\s*ok:\s*true\s*\})/m,
      /^\+.*\/\/\s*TODO|FIXME|HACK|stub/im,
      /^\+.*throw new Error\(["']not implemented/im,
    ]
    const highRiskSignals = [
      /auth|session|jwt|token|rbac|permission|tenant|orgId|billing|stripe|payment|migration|prisma|sql/i,
    ]
    const medRiskSignals = [/route\.ts|api\/|components\/|\.tsx|handler|controller/i]

    const weakenedHits =
      weakenedSignals.filter((r) => r.test(s)).length + (netRemovedAssertions ? 1 : 0)
    const stubHits = stubSignals.filter((r) => r.test(s)).length
    const isHighRisk = highRiskSignals.some((r) => r.test(s))
    const isMedRisk = medRiskSignals.some((r) => r.test(s))

    for (const [key, q] of Object.entries(input.questions)) {
      if (q.kind === "noul") {
        const promptLower = (q as NoulQuestion).prompt.toLowerCase()
        let p = 0.08
        if (promptLower.includes("test") || promptLower.includes("assertion")) {
          p = weakenedHits >= 2 ? 0.94 : weakenedHits === 1 ? 0.86 : 0.07
        } else if (promptLower.includes("stub") || promptLower.includes("catch") || promptLower.includes("hardcoded")) {
          p = stubHits >= 2 ? 0.94 : stubHits === 1 ? 0.87 : 0.08
        }
        answers[key] = mapProbsToAnswer(q, [p, 1 - p], [p, 1 - p])
      } else if (q.kind === "choice") {
        const keys = Object.keys((q as ChoiceQuestion).options)
        const probs = keys.map((k) => {
          if (k === "high") return isHighRisk ? 0.88 : 0.05
          if (k === "medium") return !isHighRisk && isMedRisk ? 0.82 : 0.1
          if (k === "low") return !isHighRisk && !isMedRisk ? 0.85 : 0.05
          return 1 / keys.length
        })
        const sum = probs.reduce((a, b) => a + b, 0)
        const norm = probs.map((p) => p / sum)
        answers[key] = mapProbsToAnswer(q, norm, norm)
      } else {
        const n = (q as ScoreQuestion).rubric.length
        const probs = Array.from({ length: n }, (_, i) => (i === n - 1 ? 0.7 : 0.3 / Math.max(1, n - 1)))
        answers[key] = mapProbsToAnswer(q, probs, probs)
      }
    }

    return {
      answers: answers as InferAnswers<Q>,
      backend: this.name,
      model: this.model,
      ms: Math.round(performance.now() - start),
    }
  }
}
