import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs"
import path from "node:path"
import type { Vitest } from "vitest/node"
import { createVitest } from "vitest/node"
import { stripAnsi } from "../verdict.js"

export interface VitestFailureItem {
  testFile: string
  testName: string
  message: string
  at: string
}

export interface WarmVitestRunResult {
  testsRun: string[]
  passed: number
  failed: number
  failures: VitestFailureItem[]
  ms: number
  warm: boolean
}

const TEST_FILE_RE = /\.(test|spec)\.(ts|tsx|js|jsx|mts|cts)$/i
const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", ".next", ".gauntlet", "coverage", "build"])

function discoverAllTestFiles(repoRoot: string): string[] {
  const out: string[] = []
  function walk(dir: string) {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.isFile() && TEST_FILE_RE.test(entry.name)) {
        out.push(path.relative(repoRoot, full).split(path.sep).join("/"))
      }
    }
  }
  walk(repoRoot)
  return out
}

/**
 * Resolves existing test files impacted by `changedRelPaths` via:
 * 1. Changed test files directly
 * 2. Matching stem conventions (`src/pricing.ts` -> `*pricing*.test.ts`)
 * 3. Direct import-path references inside test files
 */
export function findAffectedTestFiles(repoRoot: string, changedRelPaths: string[]): string[] {
  const allTests = discoverAllTestFiles(repoRoot)
  if (allTests.length === 0) return []

  const affected = new Set<string>()
  const changedStems = new Set<string>()
  const changedNorm = new Set<string>()

  for (const rel of changedRelPaths) {
    const norm = rel.split(path.sep).join("/")
    changedNorm.add(norm)
    if (TEST_FILE_RE.test(norm) && existsSync(path.join(repoRoot, norm))) {
      affected.add(norm)
      continue
    }
    const base = path.basename(norm).replace(/\.(ts|tsx|js|jsx|mts|cts)$/i, "")
    if (base && base !== "index") {
      changedStems.add(base.toLowerCase())
    }
  }

  for (const testRel of allTests) {
    if (affected.has(testRel)) continue
    const testBase = path.basename(testRel).toLowerCase()
    let matched = false
    for (const stem of changedStems) {
      if (testBase.includes(stem)) {
        matched = true
        break
      }
    }
    if (!matched) {
      try {
        const content = readFileSync(path.join(repoRoot, testRel), "utf8")
        for (const stem of changedStems) {
          if (content.includes(`/${stem}`) || content.includes(`'${stem}'`) || content.includes(`"${stem}"`)) {
            matched = true
            break
          }
        }
      } catch {
        // ignore unreadable test file
      }
    }
    if (matched) affected.add(testRel)
  }

  return Array.from(affected).sort()
}

function collectFailuresFromVitest(vitest: Vitest, repoRoot: string): {
  passed: number
  failed: number
  failures: VitestFailureItem[]
} {
  let passed = 0
  let failed = 0
  const failures: VitestFailureItem[] = []

  const files = vitest.state.getFiles()
  for (const file of files) {
    const relFile = path.relative(repoRoot, file.filepath).split(path.sep).join("/")

    function walkTask(task: {
      name: string
      type: string
      tasks?: unknown[]
      result?: { state?: string; errors?: Array<{ message?: string; stack?: string }> }
    }) {
      if (task.type === "test") {
        const state = task.result?.state
        if (state === "pass") {
          passed++
        } else if (state === "fail") {
          failed++
          const firstErr = task.result?.errors?.[0]
          const rawMsg = firstErr?.message ?? "Test failed"
          const cleanMsg = stripAnsi(rawMsg).slice(0, 280)
          let at = relFile
          if (firstErr?.stack) {
            const match = firstErr.stack.match(/\(([^)]+:\d+):\d+\)/) ?? firstErr.stack.match(/at ([^\s]+:\d+):\d+/)
            if (match?.[1]) {
              at = path.relative(repoRoot, match[1]).split(path.sep).join("/")
            }
          }
          failures.push({
            testFile: relFile,
            testName: task.name,
            message: cleanMsg,
            at,
          })
        }
      }
      if (Array.isArray(task.tasks)) {
        for (const child of task.tasks) {
          walkTask(child as typeof task)
        }
      }
    }

    if (file.result?.state === "fail" && (!file.tasks || file.tasks.length === 0)) {
      failed++
      const firstErr = file.result.errors?.[0]
      failures.push({
        testFile: relFile,
        testName: "(suite load error)",
        message: stripAnsi(firstErr?.message ?? "Failed to load test file").slice(0, 280),
        at: relFile,
      })
    } else {
      for (const t of file.tasks) {
        walkTask(t as Parameters<typeof walkTask>[0])
      }
    }
  }

  return { passed, failed, failures }
}

/**
 * Persistent programmatic Vitest runner (`createVitest`) that keeps Vite's
 * module graph and worker pool warm across agent verification turns.
 */
export class WarmVitestPool {
  private readonly repoRoot: string
  private vitest: Vitest | null = null
  private runs = 0

  constructor(repoRoot: string) {
    const resolved = path.resolve(repoRoot)
    try {
      this.repoRoot = existsSync(resolved) ? realpathSync.native(resolved) : resolved
    } catch {
      this.repoRoot = resolved
    }
  }

  private async ensureReady(): Promise<{ vitest: Vitest; warm: boolean }> {
    if (this.vitest) {
      return { vitest: this.vitest, warm: true }
    }
    const vitest = await createVitest("test", {
      root: this.repoRoot,
      watch: false,
      run: true,
      reporters: [{ onInit() {} }],
      silent: true,
      passWithNoTests: true,
      pool: "forks",
    })
    await vitest.standalone()
    this.vitest = vitest
    return { vitest, warm: false }
  }

  async runTests(
    testRelPaths: string[],
    changedRelPaths: string[] = []
  ): Promise<WarmVitestRunResult> {
    const start = performance.now()
    if (testRelPaths.length === 0) {
      return {
        testsRun: [],
        passed: 0,
        failed: 0,
        failures: [],
        ms: Math.round(performance.now() - start),
        warm: this.runs > 0,
      }
    }

    const { vitest, warm } = await this.ensureReady()
    this.runs++

    // Invalidate changed source and test files so Vite re-transforms only modified modules
    for (const rel of [...changedRelPaths, ...testRelPaths]) {
      const abs = path.resolve(this.repoRoot, rel).split(path.sep).join("/")
      try {
        vitest.invalidateFile(abs)
      } catch {
        // ignore files not yet in module graph
      }
    }

    const specs = await vitest.globTestSpecifications(testRelPaths)
    if (specs.length === 0) {
      return {
        testsRun: [],
        passed: 0,
        failed: 0,
        failures: [],
        ms: Math.round(performance.now() - start),
        warm,
      }
    }

    await vitest.runTestSpecifications(specs, true)
    const { passed, failed, failures } = collectFailuresFromVitest(vitest, this.repoRoot)

    return {
      testsRun: testRelPaths,
      passed,
      failed,
      failures,
      ms: Math.round(performance.now() - start),
      warm,
    }
  }

  async close(): Promise<void> {
    if (this.vitest) {
      await this.vitest.close()
      this.vitest = null
    }
  }
}
