/**
 * Calibration utilities for System-One single-forward-pass logprob decisions.
 * Small instruction-tuned models (1.5B–7B) are typically overconfident (temperature < 1);
 * temperature scaling (T > 1) softens logits into calibrated probabilities.
 */

export function softmaxFromLogprobs(logprobs: number[], temperature = 1.0): number[] {
  if (logprobs.length === 0) return []
  const T = Math.max(0.05, temperature)
  const scaled = logprobs.map((lp) => lp / T)
  const maxVal = Math.max(...scaled)
  const exps = scaled.map((v) => Math.exp(v - maxVal))
  const sum = exps.reduce((a, b) => a + b, 0)
  if (sum <= 0 || !Number.isFinite(sum)) {
    return logprobs.map(() => 1 / logprobs.length)
  }
  return exps.map((e) => e / sum)
}

export function applyTemperatureScaling(probs: number[], temperature: number): number[] {
  if (probs.length === 0) return []
  if (Math.abs(temperature - 1.0) < 1e-6) return probs
  const eps = 1e-9
  const logprobs = probs.map((p) => Math.log(Math.max(eps, Math.min(1, p))))
  return softmaxFromLogprobs(logprobs, temperature)
}

export interface CalibrationSample {
  /** Uncalibrated class logprobs or probabilities */
  logprobs: number[]
  /** Ground-truth winning class index */
  trueIndex: number
}

/**
 * Fits scalar temperature `T` by minimizing Negative Log-Likelihood (NLL)
 * over a labeled holdout set using coarse-to-fine grid search.
 */
export function fitTemperature(samples: CalibrationSample[]): { temperature: number; nll: number } {
  if (samples.length === 0) return { temperature: 1.0, nll: 0 }

  function nllAt(T: number): number {
    let total = 0
    for (const s of samples) {
      const probs = softmaxFromLogprobs(s.logprobs, T)
      const p = Math.max(1e-9, probs[s.trueIndex] ?? 1e-9)
      total -= Math.log(p)
    }
    return total / samples.length
  }

  let bestT = 1.0
  let bestNll = nllAt(1.0)

  // Coarse sweep: 0.25 -> 5.0
  for (let t = 0.25; t <= 5.0; t += 0.1) {
    const loss = nllAt(t)
    if (loss < bestNll) {
      bestNll = loss
      bestT = t
    }
  }

  // Fine sweep around bestT
  const low = Math.max(0.1, bestT - 0.15)
  const high = bestT + 0.15
  for (let t = low; t <= high; t += 0.01) {
    const loss = nllAt(t)
    if (loss < bestNll) {
      bestNll = loss
      bestT = t
    }
  }

  return {
    temperature: Number(bestT.toFixed(2)),
    nll: Number(bestNll.toFixed(4)),
  }
}

export interface VetoPolicyConfig {
  /** Probability >= vetoThreshold triggers an immediate AGENT_SHORTCUT veto */
  vetoThreshold: number
  /** Probability in [escalateLow, vetoThreshold) triggers Loop 2 CoT escalation */
  escalateLow: number
}

export const DEFAULT_VETO_POLICY: VetoPolicyConfig = {
  vetoThreshold: 0.82,
  escalateLow: 0.30,
}

export type GateAction = "CLEAR" | "VETO" | "ESCALATE"

/**
 * Enforces the Veto-Only / Escalate policy:
 * System-One can VETO or ESCALATE, never rubber-stamp PASS on its own.
 */
export function classifyVetoProbability(
  prob: number,
  policy: VetoPolicyConfig = DEFAULT_VETO_POLICY
): GateAction {
  if (prob >= policy.vetoThreshold) return "VETO"
  if (prob >= policy.escalateLow) return "ESCALATE"
  return "CLEAR"
}
