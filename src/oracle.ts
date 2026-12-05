import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, symlinkSync, unlinkSync } from "node:fs"
import path from "node:path"
import { isDeclaredDiff, matchesAllowedError } from "./dsl.js"
import type { AnyFn, FailureClassification, GauntletContract } from "./types.js"
import { deepClone, deepEqual, extractLocation, safeSerialize } from "./verdict.js"

export interface WorktreeHandle {
  worktreePath: string
  baseRef: string
  cleanup: () => void
}

/**
 * Checks out `baseRef` into an ephemeral detached git worktree under `runDir/base-worktree`
 * and symlinks `node_modules` for zero-install execution.
 */
export function createBaseWorktree(
  repoRoot: string,
  runDir: string,
  baseRef = "HEAD"
): WorktreeHandle | null {
  try {
    execFileSync("git", ["rev-parse", "--verify", baseRef], {
      cwd: repoRoot,
      stdio: "pipe",
    })
  } catch {
    return null
  }

  const worktreePath = path.join(runDir, "base-worktree")
  mkdirSync(path.dirname(worktreePath), { recursive: true })
  try {
    execFileSync("git", ["worktree", "prune"], { cwd: repoRoot, stdio: "pipe" })
  } catch {
    // ignore prune failures
  }

  execFileSync("git", ["worktree", "add", "--detach", worktreePath, baseRef], {
    cwd: repoRoot,
    stdio: "pipe",
  })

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
      symlinkSync(srcMod, dstMod, "dir")
      linkedModules.push(dstMod)
    }
  }

  let cleaned = false
  return {
    worktreePath,
    baseRef,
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
