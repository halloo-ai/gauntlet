/**
 * Calibration utilities for System-One single-forward-pass logprob decisions.
 * Small instruction-tuned models (1.5B–7B) are typically overconfident (temperature < 1);
 * temperature scaling (T > 1) softens logits into calibrated probabilities.
 */

export function logSumExp(logprobs: number[]): number {
  if (logprobs.length === 0) return -15
  if (logprobs.length === 1) return logprobs[0]
  const maxVal = Math.max(...logprobs)
  if (!Number.isFinite(maxVal)) return -15
  let sum = 0
  for (const lp of logprobs) {
    sum += Math.exp(lp - maxVal)
  }
  return maxVal + Math.log(Math.max(1e-12, sum))
}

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

/**
 * Computes Expected Calibration Error (ECE) over `bins` uniform confidence buckets.
 */
export function computeEce(samples: CalibrationSample[], temperature = 1.0, bins = 10): number {
  if (samples.length === 0) return 0
  const bucketAcc = new Array<number>(bins).fill(0)
  const bucketConf = new Array<number>(bins).fill(0)
  const bucketCount = new Array<number>(bins).fill(0)

  for (const s of samples) {
    const probs = softmaxFromLogprobs(s.logprobs, temperature)
    let predIdx = 0
    for (let i = 1; i < probs.length; i++) {
      if (probs[i] > probs[predIdx]) predIdx = i
    }
    const conf = probs[predIdx] ?? 0
    const acc = predIdx === s.trueIndex ? 1 : 0
    const bin = Math.min(bins - 1, Math.max(0, Math.floor(conf * bins)))
    bucketCount[bin]++
    bucketConf[bin] += conf
    bucketAcc[bin] += acc
  }

  let ece = 0
  for (let b = 0; b < bins; b++) {
    if (bucketCount[b] === 0) continue
    const avgConf = bucketConf[b] / bucketCount[b]
    const avgAcc = bucketAcc[b] / bucketCount[b]
    ece += (bucketCount[b] / samples.length) * Math.abs(avgAcc - avgConf)
  }
  return Number(ece.toFixed(4))
}

/**
 * Computes multi-class Brier score (mean squared error over one-hot targets).
 */
export function computeBrier(samples: CalibrationSample[], temperature = 1.0): number {
  if (samples.length === 0) return 0
  let total = 0
  for (const s of samples) {
    const probs = softmaxFromLogprobs(s.logprobs, temperature)
    for (let i = 0; i < probs.length; i++) {
      const target = i === s.trueIndex ? 1 : 0
      total += (probs[i] - target) ** 2
    }
  }
  return Number((total / samples.length).toFixed(4))
}

export interface VetoPolicyConfig {
  /** Probability >= vetoThreshold triggers an immediate AGENT_SHORTCUT veto */
  vetoThreshold: number
  /** Probability in [escalateLow, vetoThreshold) triggers Loop 2 CoT escalation */
  escalateLow: number
}

export const DEFAULT_VETO_POLICY: VetoPolicyConfig = {
  vetoThreshold: 0.8,
  escalateLow: 0.25,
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
