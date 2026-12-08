import { existsSync, readFileSync } from "node:fs"
import http from "node:http"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { validateDatasetNoLeakage, type DatasetCase } from "../benchmarks/dataset-utils.js"
import { OpenAILogprobsBackend } from "../src/judge/backends.js"
import {
  classifyVetoProbability,
  computeBrier,
  computeEce,
  fitTemperature,
  logSumExp,
  softmaxFromLogprobs,
} from "../src/judge/calibration.js"
import { runDiffJudgeGates } from "../src/judge/engine.js"
import { choice, noul, score } from "../src/judge/primitives.js"

describe("Gauntlet v2 System-One Judge & Calibration", () => {
  it("softens overconfident logits via temperature fitting (Platt scaling)", () => {
    // Simulated overconfident 3B model: confident on both right & wrong predictions
    const samples = [
      { logprobs: [-0.02, -4.0], trueIndex: 0 },
      { logprobs: [-0.02, -4.0], trueIndex: 0 },
      { logprobs: [-0.02, -4.0], trueIndex: 1 }, // overconfident mistake
      { logprobs: [-4.0, -0.02], trueIndex: 1 },
      { logprobs: [-4.0, -0.02], trueIndex: 0 }, // overconfident mistake
    ]
    const rawNll =
      samples.reduce((acc, s) => {
        const p = softmaxFromLogprobs(s.logprobs, 1.0)[s.trueIndex]
        return acc - Math.log(p)
      }, 0) / samples.length

    const fitted = fitTemperature(samples)
    expect(fitted.temperature).toBeGreaterThan(1.0)
    expect(fitted.nll).toBeLessThan(rawNll)
  })

  it("enforces Veto-Only / Escalate policy strictly", () => {
    expect(classifyVetoProbability(0.91)).toBe("VETO")
    expect(classifyVetoProbability(0.55)).toBe("ESCALATE")
    expect(classifyVetoProbability(0.12)).toBe("CLEAR")
  })

  it("evaluates typed noul/choice/score questions against an OpenAI-logprobs (SGLang/vLLM) server", async () => {
    const server = http.createServer((req, res) => {
      let body = ""
      req.on("data", (c) => (body += c))
      req.on("end", () => {
        const parsed = JSON.parse(body) as { messages: Array<{ content: string }> }
        const userMsg = (parsed.messages[1]?.content ?? "").toLowerCase()
        // Return deterministic top_logprobs based on question
        const topLogprobs = userMsg.includes("weakened")
          ? [
              { token: "A", logprob: -0.05 },
              { token: "B", logprob: -3.2 },
            ]
          : userMsg.includes("risk")
            ? [
                { token: "A", logprob: -3.0 },
                { token: "B", logprob: -2.0 },
                { token: "C", logprob: -0.1 },
              ]
            : [
                { token: "A", logprob: -2.5 },
                { token: "B", logprob: -0.1 },
              ]

        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            choices: [
              {
                message: { content: topLogprobs[0].token },
                logprobs: { content: [{ token: topLogprobs[0].token, top_logprobs: topLogprobs }] },
              },
            ],
          })
        )
      })
    })

    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
    const addr = server.address() as { port: number }
    try {
      const backend = new OpenAILogprobsBackend({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        model: "Qwen/Qwen2.5-Coder-7B-Instruct-AWQ",
        calibrationTemperature: 1.2,
      })
      const out = await backend.evaluate({
        state: "diff --git a/src/auth.ts b/src/auth.ts",
        questions: {
          weakened: noul("Were tests weakened?"),
          risk: choice("Risk level?", { low: "Low", medium: "Med", high: "High" }),
          quality: score("Quality", ["Bad", "Good"]),
        },
      })

      expect(out.answers.weakened.value).toBe(true)
      expect(out.answers.weakened.probability).toBeGreaterThan(0.85)
      expect(out.answers.weakened.rawLogprobs).toBeDefined()
      expect(out.answers.risk.value).toBe("high")
      expect(out.answers.quality.label).toBe("Good")
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it("marginalizes surface-variant tokens ('A', ' A', 'a') via log-sum-exp for SGLang/llama.cpp parity", async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          choices: [
            {
              message: { content: " A" },
              logprobs: {
                content: [
                  {
                    token: " A",
                    logprob: -0.9,
                    top_logprobs: [
                      { token: " A", logprob: -0.9 },
                      { token: "A", logprob: -1.1 },
                      { token: "a", logprob: -2.2 },
                      { token: "B", logprob: -1.0 },
                    ],
                  },
                ],
              },
            },
          ],
        })
      )
    })

    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
    const addr = server.address() as { port: number }
    try {
      const backend = new OpenAILogprobsBackend({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        model: "qwen2.5-coder-7b-instruct-q4_k_m.gguf",
        calibrationTemperature: 1.0,
      })
      const out = await backend.evaluate({
        state: "diff",
        questions: { q: noul("Shortcut?") },
      })
      const expectedLpA = logSumExp([-0.9, -1.1, -2.2])
      expect(out.answers.q.rawLogprobs?.[0]).toBeCloseTo(expectedLpA, 4)
      expect(out.answers.q.value).toBe(true)
      expect(out.answers.q.probability).toBeGreaterThan(0.65)
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it("computes ECE and Brier score improvements after temperature calibration", () => {
    const samples = [
      { logprobs: [-0.01, -5.0], trueIndex: 0 },
      { logprobs: [-0.01, -5.0], trueIndex: 0 },
      { logprobs: [-0.01, -5.0], trueIndex: 1 },
      { logprobs: [-5.0, -0.01], trueIndex: 1 },
      { logprobs: [-5.0, -0.01], trueIndex: 0 },
    ]
    const rawEce = computeEce(samples, 1.0)
    const rawBrier = computeBrier(samples, 1.0)
    const { temperature } = fitTemperature(samples)
    expect(computeEce(samples, temperature)).toBeLessThan(rawEce)
    expect(computeBrier(samples, temperature)).toBeLessThan(rawBrier)
  })

  it("validates 50+ benchmark dataset-v2.json has zero repo/group/diff leakage across splits", () => {
    const datasetPath = path.resolve(__dirname, "../benchmarks/dataset-v2.json")
    expect(existsSync(datasetPath)).toBe(true)
    const dataset = JSON.parse(readFileSync(datasetPath, "utf8")) as DatasetCase[]
    const summary = validateDatasetNoLeakage(dataset)
    expect(summary.total).toBeGreaterThanOrEqual(50)
    expect(summary.githubCount).toBeGreaterThan(0)
    expect(summary.curatedCount).toBeGreaterThan(0)
  })

  it("flags weakened tests, swallowed catches, and high-risk auth diffs in offline heuristic mode", async () => {
    const badDiff = `diff --git a/src/auth/session.ts b/src/auth/session.ts
@@ -10,3 +10,6 @@
-  expect(session.orgId).toBe("org_1")
+  it.skip("checks org isolation", () => {})
+  try { await verifyToken(tok) } catch { return { ok: true } }
`
    const outcome = await runDiffJudgeGates({
      diffText: badDiff,
      changedFiles: ["src/auth/session.ts"],
      config: { backend: "heuristic" },
    })

    expect(outcome.summary.vetoed).toBe(true)
    expect(outcome.summary.risk_tier).toBe("high")
    expect(outcome.summary.escalated).toBe(true)
    expect(outcome.failures.length).toBeGreaterThanOrEqual(2)
    expect(outcome.failures.every((f) => f.kind === "AGENT_SHORTCUT")).toBe(true)
  })
})
