#!/usr/bin/env node
import {
  ensureDaemonRunning,
  getDaemonStatus,
  runZeroConfigViaDaemon,
  stopDaemon,
} from "./daemon/client.js"
import { startGauntletDaemon } from "./daemon/server.js"
import { scopeDiffToContracts } from "./diff-scope.js"
import { installAgentHooks } from "./hooks.js"
import { lockContractFile, lockContractFromIssue } from "./lock.js"
import { startMcpStdioServer } from "./mcp.js"
import { promoteFailure } from "./promote.js"
import { runGauntletVerify } from "./runner.js"
import type { Tier } from "./types.js"
import { formatVerdictWithinBudget } from "./verdict.js"
import { formatZeroConfigVerdict } from "./zero-config.js"

function parseBudget(raw: string | undefined): number {
  if (!raw) return 2000
  const cleaned = raw.replace(/tok$/i, "").trim()
  const num = Number(cleaned)
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error(`Invalid --budget value "${raw}" (expected e.g. 2000tok or 2000)`)
  }
  return Math.floor(num)
}

function parseFlags(argv: string[]): { positional: string[]; flags: Record<string, string | boolean | string[]> } {
  const positional: string[] = []
  const flags: Record<string, string | boolean | string[]> = {}

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith("--")) {
      positional.push(arg)
      continue
    }
    const key = arg.slice(2)
    const next = argv[i + 1]
    const hasValue = next !== undefined && !next.startsWith("--")
    if (hasValue) {
      i++
      const existing = flags[key]
      if (existing === undefined) {
        flags[key] = next
      } else if (Array.isArray(existing)) {
        existing.push(next)
      } else if (typeof existing === "string") {
        flags[key] = [existing, next]
      } else {
        flags[key] = next
      }
    } else {
      flags[key] = true
    }
  }

  return { positional, flags }
}

function asStringArray(val: string | boolean | string[] | undefined): string[] | undefined {
  if (!val || val === true) return undefined
  return Array.isArray(val) ? val : [val]
}

async function main() {
  const repoRoot = process.cwd()
  const [command, ...rest] = process.argv.slice(2)
  const { positional, flags } = parseFlags(rest)

  if (!command || command === "--help" || command === "help") {
    console.log(
      JSON.stringify(
        {
          commands: [
            "gauntlet init [--git-hook] [--no-claude] [--no-mcp]",
            "gauntlet mcp",
            "gauntlet daemon start|stop|status [--foreground]",
            "gauntlet verify --zero-config [--diff HEAD] [--loop inner|pre-pr] [--no-mutation] [--no-judge] [--judge auto|sglang|mlx|heuristic] [--judge-url <url>] [--judge-model <model>] [--escalate|--no-escalate] [--escalate-url <url>] [--escalate-model <model>] [--intent <text>] [--no-daemon] [--budget 1200tok]",
            "gauntlet verify [--diff HEAD] [--tier fast|deep|visual] [--budget 2000tok] [--contract <path>] [--url <baseUrl>] [--screenshots] [--mutation-threshold 0.8] [--mutator auto|stryker|ast] [--ci] [--keep]",
            "gauntlet lock <contractPath> | --issue <number>",
            "gauntlet promote <failure-id> [--out <path>]",
            "gauntlet scope [--diff HEAD]",
          ],
        },
        null,
        2
      )
    )
    process.exit(0)
  }

  if (command === "init") {
    const res = installAgentHooks(repoRoot, {
      claude: !flags["no-claude"],
      mcp: !flags["no-mcp"],
      gitHook: Boolean(flags["git-hook"]),
    })
    console.log(JSON.stringify(res, null, 2))
    process.exit(0)
  }

  if (command === "mcp") {
    startMcpStdioServer(repoRoot)
    return
  }

  if (command === "daemon") {
    const sub = positional[0] ?? "status"
    if (sub === "start") {
      if (flags.foreground) {
        await startGauntletDaemon(repoRoot)
        return
      }
      const sock = await ensureDaemonRunning(repoRoot)
      console.log(JSON.stringify({ started: Boolean(sock), socketPath: sock }, null, 2))
      process.exit(sock ? 0 : 1)
    }
    if (sub === "stop") {
      const stopped = await stopDaemon(repoRoot)
      console.log(JSON.stringify({ stopped }, null, 2))
      process.exit(0)
    }
    const status = await getDaemonStatus(repoRoot)
    console.log(JSON.stringify(status, null, 2))
    process.exit(0)
  }

  if (command === "scope") {
    const diffRef = typeof flags.diff === "string" ? flags.diff : "HEAD"
    const res = scopeDiffToContracts(repoRoot, diffRef)
    console.log(JSON.stringify(res, null, 2))
    process.exit(0)
  }

  if (command === "lock") {
    if (typeof flags.issue === "string") {
      const num = Number(flags.issue)
      if (!Number.isInteger(num) || num <= 0) {
        throw new Error(`Invalid --issue number "${flags.issue}"`)
      }
      const res = lockContractFromIssue(repoRoot, num)
      console.log(JSON.stringify(res, null, 2))
      process.exit(0)
    }
    const contractPath = positional[0] ?? (typeof flags.contract === "string" ? flags.contract : undefined)
    if (!contractPath) {
      throw new Error("Usage: gauntlet lock <contractPath> | --issue <number>")
    }
    const res = lockContractFile(repoRoot, contractPath)
    console.log(JSON.stringify(res, null, 2))
    process.exit(0)
  }

  if (command === "promote") {
    const failureId = positional[0]
    if (!failureId) {
      throw new Error("Usage: gauntlet promote <failure-id> [--out <path>]")
    }
    const outPath = typeof flags.out === "string" ? flags.out : undefined
    const res = promoteFailure(repoRoot, failureId, {
      outPath,
      verifyWithVitest: Boolean(flags.verify),
    })
    console.log(JSON.stringify(res, null, 2))
    process.exit(0)
  }

  if (command === "verify") {
    const diffRef = typeof flags.diff === "string" ? flags.diff : "HEAD"
    const budgetTokens = parseBudget(typeof flags.budget === "string" ? flags.budget : undefined)
    const threshold =
      typeof flags["mutation-threshold"] === "string" ? Number(flags["mutation-threshold"]) : 0.8

    if (flags["zero-config"]) {
      const loopRaw = typeof flags.loop === "string" ? flags.loop : "inner"
      const loop: "inner" | "pre-pr" = loopRaw === "pre-pr" ? "pre-pr" : "inner"
      const judgeRaw = typeof flags.judge === "string" ? flags.judge : "auto"
      const judgeBackend =
        judgeRaw === "sglang" ||
        judgeRaw === "mlx" ||
        judgeRaw === "openai-compat" ||
        judgeRaw === "jev" ||
        judgeRaw === "heuristic"
          ? judgeRaw
          : "auto"

      const runEscalation = flags["no-escalate"]
        ? false
        : flags.escalate
          ? true
          : loop === "pre-pr"

      const verdict = await runZeroConfigViaDaemon(
        {
          repoRoot,
          diffRef,
          loop,
          budgetTokens,
          runMutation: !flags["no-mutation"],
          mutationThreshold: Number.isFinite(threshold) ? threshold : 0.8,
          runJudge: !flags["no-judge"],
          judgeBackend,
          judgeUrl: typeof flags["judge-url"] === "string" ? flags["judge-url"] : undefined,
          judgeModel: typeof flags["judge-model"] === "string" ? flags["judge-model"] : undefined,
          runEscalation,
          escalateUrl: typeof flags["escalate-url"] === "string" ? flags["escalate-url"] : undefined,
          escalateModel:
            typeof flags["escalate-model"] === "string" ? flags["escalate-model"] : undefined,
          intent: typeof flags.intent === "string" ? flags.intent : undefined,
        },
        { useDaemon: !flags["no-daemon"] }
      )
      console.log(formatZeroConfigVerdict(verdict, budgetTokens))
      process.exit(verdict.status === "PASS" ? 0 : 1)
    }

    const tierRaw = typeof flags.tier === "string" ? flags.tier : "fast"
    if (tierRaw !== "fast" && tierRaw !== "deep" && tierRaw !== "visual") {
      throw new Error(`Invalid --tier "${tierRaw}" (expected fast, deep, or visual)`)
    }
    const tier: Tier = tierRaw
    const contractPaths = asStringArray(flags.contract)
    const mutatorRaw = typeof flags.mutator === "string" ? flags.mutator : "auto"
    const mutatorMode =
      mutatorRaw === "stryker" || mutatorRaw === "ast" ? mutatorRaw : "auto"

    const verdict = await runGauntletVerify({
      repoRoot,
      diffRef,
      tier,
      budgetTokens,
      contractPaths,
      mutationThreshold: Number.isFinite(threshold) ? threshold : 0.8,
      mutatorMode,
      ci: Boolean(flags.ci),
      keep: Boolean(flags.keep),
      noOracle: Boolean(flags["no-oracle"]),
      baseUrl: typeof flags.url === "string" ? flags.url : undefined,
      screenshots: Boolean(flags.screenshots),
    })

    const output = formatVerdictWithinBudget(verdict, budgetTokens)
    console.log(output)
    process.exit(verdict.status === "PASS" ? 0 : 1)
  }

  throw new Error(`Unknown command "${command}". Run \`gauntlet help\` for usage.`)
}

main().catch((err) => {
  console.error(
    JSON.stringify({
      status: "FAIL",
      error: err instanceof Error ? err.message : String(err),
    })
  )
  process.exit(1)
})
