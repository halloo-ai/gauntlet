import { createHash } from "node:crypto"

export type DatasetCategory =
  | "weakened_test"
  | "stubbed_logic"
  | "high_risk_security"
  | "clean_control"

export type RiskTier = "low" | "medium" | "high"

export interface DatasetCase {
  id: string
  source: "github" | "curated"
  repo: string
  url?: string
  groupId: string
  category: DatasetCategory
  expectCatch: boolean
  labels: {
    weakenedTests: boolean
    stubbedLogic: boolean
    riskTier: RiskTier
  }
  changedFiles: string[]
  intent: string
  diffText: string
  split: "calibration" | "holdout"
}

export function normalizeDiffHash(diffText: string): string {
  const normalized = diffText
    .toLowerCase()
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .trim()
  return createHash("sha256").update(normalized).digest("hex")
}

/**
 * Assigns `calibration` / `holdout` splits by grouping strictly on `groupId`
 * (preventing repo/PR-family leakage across splits) while stratifying across categories.
 */
export function assignLeakFreeSplits(
  cases: Array<Omit<DatasetCase, "split">>
): DatasetCase[] {
  const categories: DatasetCategory[] = [
    "weakened_test",
    "stubbed_logic",
    "high_risk_security",
    "clean_control",
  ]

  // Map each groupId to its dominant category and member count
  const groupCases = new Map<string, Array<Omit<DatasetCase, "split">>>()
  for (const c of cases) {
    const arr = groupCases.get(c.groupId) ?? []
    arr.push(c)
    groupCases.set(c.groupId, arr)
  }

  const groupAssignment = new Map<string, "calibration" | "holdout">()
  const calCatCounts: Record<DatasetCategory, number> = {
    weakened_test: 0,
    stubbed_logic: 0,
    high_risk_security: 0,
    clean_control: 0,
  }
  const holdCatCounts: Record<DatasetCategory, number> = {
    weakened_test: 0,
    stubbed_logic: 0,
    high_risk_security: 0,
    clean_control: 0,
  }

  // Deterministic ordering by group size descending, then groupId
  const sortedGroups = Array.from(groupCases.entries()).sort((a, b) => {
    if (b[1].length !== a[1].length) return b[1].length - a[1].length
    return a[0].localeCompare(b[0])
  })

  for (const [groupId, items] of sortedGroups) {
    // Score imbalance if placed in calibration vs holdout across all categories of this group
    let calPenalty = 0
    let holdPenalty = 0
    for (const cat of categories) {
      const n = items.filter((i) => i.category === cat).length
      if (n === 0) continue
      calPenalty += (calCatCounts[cat] + n) - holdCatCounts[cat]
      holdPenalty += (holdCatCounts[cat] + n) - calCatCounts[cat]
    }
    const targetSplit: "calibration" | "holdout" = calPenalty <= holdPenalty ? "calibration" : "holdout"
    groupAssignment.set(groupId, targetSplit)
    for (const item of items) {
      if (targetSplit === "calibration") calCatCounts[item.category]++
      else holdCatCounts[item.category]++
    }
  }

  return cases.map((c) => ({
    ...c,
    split: groupAssignment.get(c.groupId)!,
  }))
}

export interface DatasetValidationSummary {
  total: number
  calibrationCount: number
  holdoutCount: number
  githubCount: number
  curatedCount: number
  categoryCounts: Record<DatasetCategory, { calibration: number; holdout: number }>
}

/**
 * Verifies strict zero-leakage invariants across calibration and holdout splits.
 */
export function validateDatasetNoLeakage(cases: DatasetCase[]): DatasetValidationSummary {
  if (cases.length < 50) {
    throw new Error(`Dataset must have >= 50 cases, got ${cases.length}`)
  }

  const calGroups = new Set<string>()
  const holdGroups = new Set<string>()
  const calHashes = new Set<string>()
  const holdHashes = new Set<string>()
  const seenIds = new Set<string>()

  const categoryCounts: Record<DatasetCategory, { calibration: number; holdout: number }> = {
    weakened_test: { calibration: 0, holdout: 0 },
    stubbed_logic: { calibration: 0, holdout: 0 },
    high_risk_security: { calibration: 0, holdout: 0 },
    clean_control: { calibration: 0, holdout: 0 },
  }

  let githubCount = 0
  let curatedCount = 0

  for (const c of cases) {
    if (seenIds.has(c.id)) throw new Error(`Duplicate case id: ${c.id}`)
    seenIds.add(c.id)
    if (c.source === "github") githubCount++
    else curatedCount++

    const hash = normalizeDiffHash(c.diffText)
    if (c.split === "calibration") {
      if (holdGroups.has(c.groupId)) {
        throw new Error(`Group leakage detected for groupId "${c.groupId}"`)
      }
      if (holdHashes.has(hash)) {
        throw new Error(`Diff text leakage detected for case "${c.id}"`)
      }
      calGroups.add(c.groupId)
      calHashes.add(hash)
      categoryCounts[c.category].calibration++
    } else {
      if (calGroups.has(c.groupId)) {
        throw new Error(`Group leakage detected for groupId "${c.groupId}"`)
      }
      if (calHashes.has(hash)) {
        throw new Error(`Diff text leakage detected for case "${c.id}"`)
      }
      holdGroups.add(c.groupId)
      holdHashes.add(hash)
      categoryCounts[c.category].holdout++
    }
  }

  for (const [cat, counts] of Object.entries(categoryCounts)) {
    if (counts.calibration === 0 || counts.holdout === 0) {
      throw new Error(
        `Category "${cat}" missing from a split (cal=${counts.calibration}, hold=${counts.holdout})`
      )
    }
  }

  return {
    total: cases.length,
    calibrationCount: cases.filter((c) => c.split === "calibration").length,
    holdoutCount: cases.filter((c) => c.split === "holdout").length,
    githubCount,
    curatedCount,
    categoryCounts,
  }
}
