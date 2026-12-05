import * as fc from "fast-check"
import type { AnyFn, GauntletContract } from "./types.js"
import { deepClone, extractLocation, safeSerialize } from "./verdict.js"

export interface InterleavingOutcome {
  ok: boolean
  counterexample?: unknown
  got?: unknown
  at?: string
  hint?: string
}

/**
 * Deep-tier async interleaving search: executes two concurrent invocations of `contract.target`
 * under `fc.scheduler()` deterministic promise scheduling to uncover shared-state races.
 */
export async function runInterleavingCheck<Fn extends AnyFn>(
  contract: GauntletContract<Fn>,
  paramArbitraries: fc.Arbitrary<unknown>[],
  opts: { repoRoot: string; numRuns?: number }
): Promise<InterleavingOutcome> {
  const tupleArb = paramArbitraries.length > 0 ? fc.tuple(...paramArbitraries) : fc.constant([] as unknown[])
  let failureDetail: Omit<InterleavingOutcome, "ok"> | null = null

  try {
    await fc.assert(
      fc.asyncProperty(fc.scheduler(), tupleArb, tupleArb, async (s, argsA, argsB) => {
        const scheduledFn = s.scheduleFunction(async (args: unknown[]) => {
          return await contract.target(...deepClone(args))
        })

        const p1 = scheduledFn(argsA)
        const p2 = scheduledFn(argsB)
        await s.waitAll()
        const results = await Promise.allSettled([p1, p2])

        const pairs: Array<{ res: PromiseSettledResult<unknown>; args: unknown[] }> = [
          { res: results[0], args: argsA },
          { res: results[1], args: argsB },
        ]

        for (const { res, args } of pairs) {
          if (res.status === "rejected") {
            failureDetail = {
              counterexample: safeSerialize({ argsA, argsB }),
              got: safeSerialize(res.reason),
              at: extractLocation(res.reason, opts.repoRoot, `${contract.targetName}:0`),
              hint: `Concurrent interleaving threw: ${res.reason instanceof Error ? res.reason.message : String(res.reason)}`,
            }
            return false
          }

          for (const inv of contract.spec.invariants) {
            const passed = await inv.check(res.value as Awaited<ReturnType<Fn>>, deepClone(args) as Parameters<Fn>)
            if (passed === false) {
              failureDetail = {
                counterexample: safeSerialize({ argsA, argsB }),
                got: safeSerialize(res.value),
                at: `${contract.targetName}:0`,
                hint: `Concurrent interleaving violated invariant "${inv.name}"`,
              }
              return false
            }
          }
        }
        return true
      }),
      { numRuns: opts.numRuns ?? 40 }
    )
    return { ok: true }
  } catch (err) {
    return {
      ok: false,
      ...(failureDetail ?? {
        got: safeSerialize(err),
        at: extractLocation(err, opts.repoRoot, `${contract.targetName}:0`),
        hint: err instanceof Error ? err.message : "Async interleaving check failed",
      }),
    }
  }
}
