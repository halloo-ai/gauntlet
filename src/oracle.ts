import { execFileSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import path from "node:path"
import { isDeclaredDiff, matchesAllowedError } from "./dsl.js"
import type { AnyFn, FailureClassification, GauntletContract } from "./types.js"
import { deepClone, deepEqual, extractLocation, safeSerialize } from "./verdict.js"

export interface WorktreeHandle {
  worktreePath: string
  baseRef: string
  sha?: string
  reused?: boolean
  cleanup: () => void
}

export interface BaseWorktreeOptions {
  /** Reuse persistent `.gauntlet/base-cache/<sha>` worktrees across turns (default: true). */
  cache?: boolean
  /** Max cached base-SHA worktrees to retain via LRU eviction (default: 3). */
  maxCacheEntries?: number
}

function linkWorkspaceNodeModules(repoRoot: string, worktreePath: string): string[] {
  const linkedModules: string[] = []
  const moduleCandidates = ["node_modules"]
  for (const entry of readdirSync(repoRoot, { withFileTypes: true })) {
    if (entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules") {
      if (existsSync(path.join(repoRoot, entry.name, "node_modules"))) {
        moduleCandidates.push(path.posix.join(entry.name, "node_modules"))
      }
    }
  }
  for (const relModules of moduleCandidates) {
    const srcMod = path.join(repoRoot, relModules)
    const dstMod = path.join(worktreePath, relModules)
    if (existsSync(srcMod) && !existsSync(dstMod) && existsSync(path.dirname(dstMod))) {
      symlinkSync(srcMod, dstMod, process.platform === "win32" ? "junction" : "dir")
      linkedModules.push(dstMod)
    }
  }
  return linkedModules
}

function removeWorktreeForce(repoRoot: string, worktreePath: string): void {
  const rootModules = path.join(worktreePath, "node_modules")
  if (existsSync(rootModules)) {
    try {
      unlinkSync(rootModules)
    } catch {
      // ignore if directory or already unlinked
    }
  }
  try {
    execFileSync("git", ["worktree", "remove", "--force", worktreePath], {
      cwd: repoRoot,
      stdio: "pipe",
    })
  } catch {
    // fallback if git metadata is missing
  }
  if (existsSync(worktreePath)) {
    try {
      rmSync(worktreePath, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
  try {
    execFileSync("git", ["worktree", "prune"], { cwd: repoRoot, stdio: "pipe" })
  } catch {
    // ignore
  }
}

/**
 * Evicts least-recently-used base-SHA worktrees under `.gauntlet/base-cache` beyond `maxEntries`.
 */
export function pruneBaseWorktreeCache(
  repoRoot: string,
  maxEntries = 3,
  keepPath?: string
): number {
  const cacheRoot = path.join(path.resolve(repoRoot), ".gauntlet", "base-cache")
  if (!existsSync(cacheRoot)) return 0

  const entries = readdirSync(cacheRoot, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => {
      const dirPath = path.join(cacheRoot, e.name)
      const readyPath = `${dirPath}.ready`
      let mtimeMs = 0
      try {
        mtimeMs = statSync(existsSync(readyPath) ? readyPath : dirPath).mtimeMs
      } catch {
        mtimeMs = 0
      }
      return { dirPath, readyPath, mtimeMs }
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs)

  let removed = 0
  const keepAbs = keepPath ? path.resolve(keepPath) : null
  let keptCount = 0
  for (const item of entries) {
    if (keepAbs && path.resolve(item.dirPath) === keepAbs) {
      keptCount++
      continue
    }
    if (keptCount < maxEntries) {
      keptCount++
      continue
    }
    removeWorktreeForce(repoRoot, item.dirPath)
    if (existsSync(item.readyPath)) {
      try {
        unlinkSync(item.readyPath)
      } catch {
        // ignore
      }
    }
    removed++
  }
  return removed
}

export function clearBaseWorktreeCache(repoRoot: string): void {
  const cacheRoot = path.join(path.resolve(repoRoot), ".gauntlet", "base-cache")
  if (!existsSync(cacheRoot)) return
  for (const entry of readdirSync(cacheRoot, { withFileTypes: true })) {
    const full = path.join(cacheRoot, entry.name)
    if (entry.isDirectory()) {
      removeWorktreeForce(repoRoot, full)
    } else {
      try {
        unlinkSync(full)
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Checks out `baseRef` into a persistent `.gauntlet/base-cache/<sha>` git worktree
 * (reused across turns for the same base commit) or an ephemeral `runDir/base-worktree`
 * when `opts.cache === false`, symlinking/junctioning `node_modules` for zero-install execution.
 */
export function createBaseWorktree(
  repoRoot: string,
  runDir: string,
  baseRef = "HEAD",
  opts: BaseWorktreeOptions = {}
): WorktreeHandle | null {
  let sha = ""
  try {
    sha = execFileSync("git", ["rev-parse", "--verify", `${baseRef}^{commit}`], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim()
  } catch {
    return null
  }

  if (opts.cache !== false && sha) {
    const cacheRoot = path.join(path.resolve(repoRoot), ".gauntlet", "base-cache")
    mkdirSync(cacheRoot, { recursive: true })
    const worktreePath = path.join(cacheRoot, sha.slice(0, 16))
    const readyPath = `${worktreePath}.ready`

    if (existsSync(readyPath) && existsSync(worktreePath)) {
      try {
        const wtHead = execFileSync("git", ["-C", worktreePath, "rev-parse", "HEAD"], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        }).trim()
        if (wtHead === sha) {
          const now = new Date()
          try {
            utimesSync(readyPath, now, now)
          } catch {
            // ignore utimes error
          }
          linkWorkspaceNodeModules(repoRoot, worktreePath)
          return {
            worktreePath,
            baseRef,
            sha,
            reused: true,
            cleanup() {
              // Persistent base-SHA cache is retained across turns
            },
          }
        }
      } catch {
        // fall through to clean rebuild
      }
    }

    if (existsSync(worktreePath) || existsSync(readyPath)) {
      removeWorktreeForce(repoRoot, worktreePath)
      if (existsSync(readyPath)) {
        try {
          unlinkSync(readyPath)
        } catch {
          // ignore
        }
      }
    }

    try {
      execFileSync("git", ["worktree", "prune"], { cwd: repoRoot, stdio: "pipe" })
    } catch {
      // ignore
    }
    execFileSync("git", ["worktree", "add", "--detach", worktreePath, sha], {
      cwd: repoRoot,
      stdio: "pipe",
    })
    linkWorkspaceNodeModules(repoRoot, worktreePath)
    writeFileSync(readyPath, JSON.stringify({ sha, createdAt: new Date().toISOString() }) + "\n", "utf8")
    pruneBaseWorktreeCache(repoRoot, opts.maxCacheEntries ?? 3, worktreePath)

    return {
      worktreePath,
      baseRef,
      sha,
      reused: false,
      cleanup() {
        // Persistent base-SHA cache is retained across turns
      },
    }
  }

  const worktreePath = path.join(runDir, "base-worktree")
  mkdirSync(path.dirname(worktreePath), { recursive: true })
  try {
    execFileSync("git", ["worktree", "prune"], { cwd: repoRoot, stdio: "pipe" })
  } catch {
    // ignore prune failures
  }

  execFileSync("git", ["worktree", "add", "--detach", worktreePath, sha || baseRef], {
    cwd: repoRoot,
    stdio: "pipe",
  })

  const linkedModules = linkWorkspaceNodeModules(repoRoot, worktreePath)

  let cleaned = false
  return {
    worktreePath,
    baseRef,
    sha,
    reused: false,
    cleanup() {
      if (cleaned) return
      cleaned = true
      for (const link of linkedModules) {
        try {
          unlinkSync(link)
        } catch {
          // ignore
        }
      }
      try {
        execFileSync("git", ["worktree", "remove", "--force", worktreePath], {
          cwd: repoRoot,
          stdio: "pipe",
        })
      } catch {
        // ignore if already removed
      }
    },
  }
}

export interface OracleEvaluationOutcome {
  ok: boolean
  classification?: FailureClassification
  rule?: string
  got?: unknown
  oldGot?: unknown
  at?: string
  hint?: string
}

async function invokeTarget(fn: AnyFn, args: unknown[]): Promise<{ ok: true; value: unknown; ms: number } | { ok: false; error: unknown; ms: number }> {
  const start = performance.now()
  try {
    const value = await fn(...args)
    return { ok: true, value, ms: performance.now() - start }
  } catch (error) {
    return { ok: false, error, ms: performance.now() - start }
  }
}

function sameError(a: unknown, b: unknown): boolean {
  if (a instanceof Error && b instanceof Error) {
    return a.name === b.name && a.message === b.message
  }
  return deepEqual(a, b)
}

/**
 * Evaluates a single input tuple against `contract.target` (new) and optionally `oldTarget`
 * from the base worktree, returning either `{ ok: true }` or a classified failure
 * (`IMPL_BUG`, `TEST_BUG`, or `CONTRACT_AMBIGUOUS`).
 */
export async function evaluateWithOracle<Fn extends AnyFn>(
  contract: GauntletContract<Fn>,
  args: unknown[],
  opts: {
    oldTarget?: AnyFn | null
    repoRoot: string
    targetLocation?: string
    inputOrigin?: "example" | "explicit" | "auto"
  }
): Promise<OracleEvaluationOutcome> {
  const snapshotArgs = deepClone(args)
  const newArgs = deepClone(args)
  const newRun = await invokeTarget(contract.target, newArgs)

  const forbids = contract.spec.forbid ?? []
  const locationFallback = opts.targetLocation ?? `${contract.targetName}:0`

  // 1. Check forbids that apply regardless of return/throw
  for (const rule of forbids) {
    if (rule.kind === "mutatesInput") {
      if (!deepEqual(newArgs, snapshotArgs)) {
        return {
          ok: false,
          classification: "IMPL_BUG",
          rule: "forbid.mutatesInput",
          got: safeSerialize(newArgs),
          at: locationFallback,
          hint: `${contract.targetName} mutated an input argument`,
        }
      }
    }
    if (rule.kind === "exceedsMs" && newRun.ms > rule.maxMs) {
      return {
        ok: false,
        classification: "IMPL_BUG",
        rule: `forbid.exceedsMs(${rule.maxMs})`,
        got: `${Math.round(newRun.ms)}ms`,
        at: locationFallback,
        hint: `Execution took ${Math.round(newRun.ms)}ms (budget ${rule.maxMs}ms)`,
      }
    }
  }

  // 2. Handle thrown errors from newTarget
  if (!newRun.ok) {
    const throwsRule = forbids.find((r) => r.kind === "throws")
    const allowed = throwsRule?.kind === "throws" ? matchesAllowedError(newRun.error, throwsRule.except) : false

    if (throwsRule && allowed) {
      // Allowed exception; still verify old vs new didn't silently change behavior
      if (opts.oldTarget) {
        const oldRun = await invokeTarget(opts.oldTarget, deepClone(args))
        if (oldRun.ok || !sameError(oldRun.error, newRun.error)) {
          const declared = isDeclaredDiff(
            contract.spec.changes,
            (oldRun.ok ? oldRun.value : { thrown: safeSerialize(oldRun.error) }) as Awaited<ReturnType<Fn>>,
            { thrown: safeSerialize(newRun.error) } as Awaited<ReturnType<Fn>>,
            args as Parameters<Fn>
          )
          if (!declared) {
            return {
              ok: false,
              classification: "CONTRACT_AMBIGUOUS",
              rule: "undeclared_diff",
              got: safeSerialize(newRun.error),
              oldGot: oldRun.ok ? safeSerialize(oldRun.value) : safeSerialize(oldRun.error),
              at: extractLocation(newRun.error, opts.repoRoot, locationFallback),
              hint: "Old and new behavior differ on thrown error without a matching changes() rule",
            }
          }
        }
      }
      return { ok: true }
    }

    // Unexpected throw: check oldTarget if available
    if (opts.oldTarget) {
      const oldRun = await invokeTarget(opts.oldTarget, deepClone(args))
      if (!oldRun.ok && sameError(oldRun.error, newRun.error) && opts.inputOrigin === "auto") {
        // Auto-synthesized input violates an implicit precondition identically in old and new code
        return {
          ok: false,
          classification: "TEST_BUG",
          rule: throwsRule ? "forbid.throws" : "unexpected_throw",
          got: safeSerialize(newRun.error),
          oldGot: safeSerialize(oldRun.error),
          at: extractLocation(newRun.error, opts.repoRoot, locationFallback),
          hint: "Auto-generated input threw identically on base commit (likely invalid domain input)",
        }
      }
    }

    return {
      ok: false,
      classification: "IMPL_BUG",
      rule: throwsRule ? "forbid.throws" : "unexpected_throw",
      got: safeSerialize(newRun.error),
      at: extractLocation(newRun.error, opts.repoRoot, locationFallback),
      hint: newRun.error instanceof Error ? newRun.error.message : String(newRun.error),
    }
  }

  // 3. Check forbid.returns
  for (const rule of forbids) {
    if (rule.kind === "returns" && rule.predicate(newRun.value)) {
      return {
        ok: false,
        classification: "IMPL_BUG",
        rule: `forbid.returns(${rule.label})`,
        got: safeSerialize(newRun.value),
        at: locationFallback,
        hint: `Forbidden return condition matched: ${rule.label}`,
      }
    }
  }

  // 4. Check locked invariants
  for (const inv of contract.spec.invariants) {
    let passed = false
    let invError: unknown = null
    try {
      const res = await inv.check(newRun.value as Awaited<ReturnType<Fn>>, deepClone(args) as Parameters<Fn>)
      passed = res !== false
    } catch (err) {
      invError = err
      passed = false
    }

    if (!passed) {
      return {
        ok: false,
        classification: "IMPL_BUG",
        rule: inv.name,
        got: invError ? safeSerialize(invError) : safeSerialize(newRun.value),
        at: invError ? extractLocation(invError, opts.repoRoot, locationFallback) : locationFallback,
        hint: invError instanceof Error ? invError.message : `Invariant "${inv.name}" returned false`,
      }
    }
  }

  // 5. Differential oracle check: old vs new must match unless contract declares a change
  if (opts.oldTarget) {
    const oldRun = await invokeTarget(opts.oldTarget, deepClone(args))
    if (!oldRun.ok) {
      const declared = isDeclaredDiff(
        contract.spec.changes,
        { thrown: safeSerialize(oldRun.error) } as Awaited<ReturnType<Fn>>,
        newRun.value as Awaited<ReturnType<Fn>>,
        args as Parameters<Fn>
      )
      if (!declared) {
        return {
          ok: false,
          classification: "CONTRACT_AMBIGUOUS",
          rule: "undeclared_diff",
          got: safeSerialize(newRun.value),
          oldGot: { thrown: safeSerialize(oldRun.error) },
          at: locationFallback,
          hint: "Old threw an error while new succeeded, and no changes() rule declared this difference",
        }
      }
    } else if (!deepEqual(oldRun.value, newRun.value)) {
      const declared = isDeclaredDiff(
        contract.spec.changes,
        oldRun.value as Awaited<ReturnType<Fn>>,
        newRun.value as Awaited<ReturnType<Fn>>,
        args as Parameters<Fn>
      )
      if (!declared) {
        return {
          ok: false,
          classification: "CONTRACT_AMBIGUOUS",
          rule: "undeclared_diff",
          got: safeSerialize(newRun.value),
          oldGot: safeSerialize(oldRun.value),
          at: locationFallback,
          hint: "Old and new outputs differ without a matching changes() rule",
        }
      }
    }
  }

  return { ok: true }
}
