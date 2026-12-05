import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import type { SavedFailureRecord } from "./types.js"

const GAUNTLET_DIR = ".gauntlet"
const LAST_FAILURES_FILE = "last-failures.json"

export interface EphemeralRunHandle {
  runId: string
  runDir: string
  cleanup: () => void
}

export function createEphemeralRunDir(repoRoot: string, keep = false): EphemeralRunHandle {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-")
  const rand = randomBytes(3).toString("hex")
  const runId = `${stamp}-${rand}`
  const runDir = path.join(repoRoot, GAUNTLET_DIR, `run-${runId}`)
  mkdirSync(runDir, { recursive: true })

  let cleaned = false
  const cleanup = () => {
    if (cleaned || keep) return
    cleaned = true
    try {
      rmSync(runDir, { recursive: true, force: true })
    } catch {
      // ignore cleanup errors
    }
  }

  return { runId, runDir, cleanup }
}

export function saveLastFailures(repoRoot: string, records: SavedFailureRecord[]): void {
  const dir = path.join(repoRoot, GAUNTLET_DIR)
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    path.join(dir, LAST_FAILURES_FILE),
    JSON.stringify(records, null, 2) + "\n",
    "utf8"
  )
}

export function loadLastFailures(repoRoot: string): SavedFailureRecord[] {
  const file = path.join(repoRoot, GAUNTLET_DIR, LAST_FAILURES_FILE)
  if (!existsSync(file)) return []
  return JSON.parse(readFileSync(file, "utf8")) as SavedFailureRecord[]
}
