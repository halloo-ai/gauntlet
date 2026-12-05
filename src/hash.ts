import { createHash } from "node:crypto"

export function normalizeContractSource(source: string): string {
  return source
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .trimEnd()
}

export function hashContractSource(source: string): string {
  return createHash("sha256").update(normalizeContractSource(source), "utf8").digest("hex")
}

export function hashMultipleContracts(sources: string[]): string {
  const combined = sources.map(normalizeContractSource).join("\n---\n")
  return createHash("sha256").update(combined, "utf8").digest("hex")
}

export function computeLineDiff(before: string, after: string): string {
  const a = normalizeContractSource(before).split("\n")
  const b = normalizeContractSource(after).split("\n")
  const out: string[] = []
  const max = Math.max(a.length, b.length)
  for (let i = 0; i < max; i++) {
    const left = a[i]
    const right = b[i]
    if (left === right) continue
    if (left !== undefined) out.push(`- L${i + 1}: ${left}`)
    if (right !== undefined) out.push(`+ L${i + 1}: ${right}`)
  }
  return out.join("\n")
}
