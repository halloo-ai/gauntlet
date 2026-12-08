import { execFileSync } from "node:child_process"
import { existsSync, realpathSync } from "node:fs"
import path from "node:path"
import { scanFileForAntiCheat } from "./anti-cheat.js"
import { loadGauntletConfig } from "./config.js"
import type {
  ZeroConfigFailure,
  ZeroConfigVerdict,
  ZeroConfigVerifyParams,
} from "./daemon/protocol.js"
import { IncrementalTsService } from "./daemon/ts-service.js"
import { findAffectedTestFiles, WarmVitestPool } from "./daemon/vitest-pool.js"
import { collectGitDiff } from "./diff-scope.js"
import { runDiffJudgeGates } from "./judge/engine.js"
import { runLoop2Escalation } from "./judge/escalate.js"
import { runTernaryMutationGate, type WarmMutatorPool } from "./mutator/runner.js"
import { estimateTokens } from "./verdict.js"

export interface ZeroConfigServices {
  tsService?: IncrementalTsService
  vitestPool?: WarmVitestPool
  mutatorPool?: WarmMutatorPool
}

function getUnifiedDiffText(repoRoot: string, baseRef: string): string {
  try {
    return execFileSync("git", ["diff", "--unified=3", baseRef], {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
    })
  } catch {
    return ""
  }
}

/**
 * Formats a ZeroConfigVerdict within the caller's token budget (default 1200tok)
 * so coding agents receive crisp, actionable failure packets without context bloat.
 */
export function formatZeroConfigVerdict(verdict: ZeroConfigVerdict, budgetTokens = 1200): string {
  const full = JSON.stringify(verdict, null, 2)
  if (estimateTokens(full) <= budgetTokens) return full

  const compact: ZeroConfigVerdict = {
    ...verdict,
    failures: [...verdict.failures],
  }
  let truncated = 0
  while (compact.failures.length > 1 && estimateTokens(JSON.stringify(compact)) > budgetTokens) {
    compact.failures.pop()
    truncated++
  }
  if (truncated > 0) compact.truncated_failures = truncated
  return JSON.stringify(compact)
}

/**
 * Runs the Zero-Config Inner Loop (or Pre-PR Loop) on any TypeScript repo with ZERO
 * `.contract.ts` files required:
 *   1. Diff scoping (changed files + hunks)
 *   2. Incremental TypeScript diagnostics on changed files
 *   3. Static AST anti-cheat guard on changed files & tests
 *   4. Warm Vitest execution of affected existing tests
 *   5. Safe in-memory ternary mutation gate on changed lines (when enabled & tests pass)
 *   6. Open-source System-One judge (Veto shortcuts & route risk escalation)
 */
export async function runZeroConfigVerify(
  params: ZeroConfigVerifyParams,
  services: ZeroConfigServices = {}
): Promise<ZeroConfigVerdict> {
  const start = performance.now()
  const resolvedRoot = path.resolve(params.repoRoot)
  let repoRoot = resolvedRoot
  try {
    if (existsSync(resolvedRoot)) repoRoot = realpathSync.native(resolvedRoot)
  } catch {
    // keep resolved path
  }
  const config = loadGauntletConfig(repoRoot)

  const { hunks } = collectGitDiff(repoRoot, params.diffRef)
  const changedFiles =
    params.includeFiles && params.includeFiles.length > 0
      ? params.includeFiles
      : hunks.map((h) => h.relPath)

  const failures: ZeroConfigFailure[] = []
  let failSeq = 0
  const nextId = (prefix = "f") => `${prefix}-${String(++failSeq).padStart(2, "0")}`

  const ownsTs = !services.tsService
  const ownsVitest = !services.vitestPool
  const tsService = services.tsService ?? new IncrementalTsService(repoRoot)
  const vitestPool = services.vitestPool ?? new WarmVitestPool(repoRoot)
  let warm = false

  try {
    // 1. Incremental TypeScript check strictly on changed files
    const tsCheck = tsService.checkFiles(changedFiles)
    warm = warm || tsCheck.warm
    for (const d of tsCheck.diagnostics) {
      failures.push({
        id: nextId("ts"),
        kind: "TYPE_ERROR",
        at: `${d.relPath}:${d.line}`,
        rule: `TS${d.code}`,
        hint: d.message,
      })
    }

    // 2. Static AST anti-cheat scan on changed test & contract files
    // (Server-side src/ files legitimately read process.env.*_API_KEY / DATABASE_URL;
    // client-bundle secret leaks in src/ are caught by System-One + Loop 2 AppSec.)
    const testOrContractRe = /(^|\/)(tests?|__tests__)\/|\.(test|spec|contract)\.(ts|tsx|mts|cts)$/i
    for (const rel of changedFiles) {
      if (!/\.(ts|tsx|mts|cts)$/i.test(rel)) continue
      if (!testOrContractRe.test(rel)) continue
      const abs = path.resolve(repoRoot, rel)
      if (!existsSync(abs)) continue
      const violations = scanFileForAntiCheat(repoRoot, rel, params.loop === "pre-pr" ? "deep" : "fast", {
        blockedHosts: config.blockedHosts,
        secretEnvKeys: config.secretEnvKeys,
      })
      for (const v of violations) {
        failures.push({
          id: nextId("ac"),
          kind: "ANTI_CHEAT",
          at: v.at,
          rule: v.rule,
          hint: v.detail,
        })
      }
    }

    // 3. System-One Judge (runs in parallel with affected Vitest tests)
    const affectedTests = findAffectedTestFiles(repoRoot, changedFiles)
    const shouldRunEscalation = params.runEscalation ?? params.loop === "pre-pr"
    const diffText =
      params.runJudge || shouldRunEscalation ? getUnifiedDiffText(repoRoot, params.diffRef) : ""

    const [vitestRes, judgeRes] = await Promise.all([
      vitestPool.runTests(affectedTests, changedFiles),
      params.runJudge && changedFiles.length > 0
        ? runDiffJudgeGates({
            diffText,
            changedFiles,
            intent: params.intent,
            config: {
              backend: params.judgeBackend ?? "auto",
              url: params.judgeUrl,
              model: params.judgeModel,
            },
          })
        : Promise.resolve(null),
    ])

    warm = warm || vitestRes.warm
    for (const tf of vitestRes.failures) {
      failures.push({
        id: nextId("t"),
        kind: "TEST_FAIL",
        at: tf.at,
        rule: tf.testName,
        hint: tf.message,
      })
    }

    if (judgeRes) {
      failures.push(...judgeRes.failures)
    }

    // 4. Safe In-Memory Ternary Mutation Gate (only when tests passed & requested)
    let mutationScore: number | null = null
    let mutantsKilled: number | undefined
    let mutantsTotal: number | undefined

    const canMutate =
      params.runMutation &&
      vitestRes.failed === 0 &&
      affectedTests.length > 0 &&
      hunks.length > 0

    if (canMutate) {
      const mutRes = await runTernaryMutationGate({
        repoRoot,
        changedHunks: hunks,
        testRelPaths: affectedTests,
        maxMutants: params.loop === "pre-pr" ? 30 : 15,
        mutatorPool: services.mutatorPool,
      })
      if (mutRes.total > 0) {
        mutationScore = mutRes.score
        mutantsKilled = mutRes.killed
        mutantsTotal = mutRes.total
        if (mutRes.score < params.mutationThreshold) {
          for (const sm of mutRes.survivingMutants) {
            failures.push({
              id: nextId("m"),
              kind: "SURVIVING_MUTANT",
              at: sm.at,
              rule: `mutation.${sm.mutator}`,
              diff: sm.diff,
              hint: `Existing tests did not fail when ${sm.diff} was mutated at ${sm.at}. Add a test asserting this boundary.`,
            })
          }
        }
      }
    }

    let escalated = Boolean(judgeRes?.summary.escalated)
    let escalationSummary: ZeroConfigVerdict["escalation"] | undefined

    // 5. Loop 2 CoT AppSec Escalation (when System-One escalates and pre-pr or explicit --escalate is enabled)
    if (escalated && shouldRunEscalation && diffText) {
      const escRes = await runLoop2Escalation({
        diffText,
        changedFiles,
        intent: params.intent,
        escalationReason: judgeRes?.summary.escalation_reason,
        config: {
          backend:
            params.judgeBackend === "heuristic"
              ? "heuristic"
              : params.judgeBackend === "openai-compat"
                ? "openai-compat"
                : params.judgeBackend === "sglang"
                  ? "sglang"
                  : "auto",
          url: params.escalateUrl ?? params.judgeUrl,
          model: params.escalateModel ?? params.judgeModel,
        },
      })
      escalationSummary = escRes.summary
      failures.push(...escRes.failures)
      if (escRes.summary.cleared && escRes.failures.length === 0) {
        escalated = false
      }
    }

    const hasHardFailure = failures.length > 0
    const status: ZeroConfigVerdict["status"] = hasHardFailure
      ? "FAIL"
      : escalated
        ? "ESCALATE"
        : "PASS"

    const nextAction: ZeroConfigVerdict["next_action"] = hasHardFailure
      ? "FIX_CODE_AND_RERUN"
      : escalated
        ? "RUN_PRE_PR_ESCALATION"
        : "NONE"

    return {
      status,
      loop: params.loop,
      changed_files: changedFiles,
      tests_run: vitestRes.testsRun,
      failures,
      mutation_score: mutationScore,
      ...(mutantsKilled !== undefined ? { mutants_killed: mutantsKilled } : {}),
      ...(mutantsTotal !== undefined ? { mutants_total: mutantsTotal } : {}),
      ...(judgeRes ? { judge: judgeRes.summary } : {}),
      ...(escalationSummary ? { escalation: escalationSummary } : {}),
      escalated,
      next_action: nextAction,
      ms: Math.round(performance.now() - start),
      warm,
    }
  } finally {
    if (ownsTs) tsService.dispose()
    if (ownsVitest) await vitestPool.close()
  }
}
