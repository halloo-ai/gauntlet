"use client"

import { useState } from "react"
import { Check, Copy } from "lucide-react"
import { CodeBlock } from "./CodeBlock"

const AGENT_SKILL_SNIPPET = `# 1. Copy the Blind Contract Skill into your agent's skill directory
mkdir -p .claude/skills/gauntlet-contract   # or .gemini/skills/ / .cursor/skills/
cp node_modules/gauntlet-verify/skills/gauntlet-contract/SKILL.md \\
   .claude/skills/gauntlet-contract/SKILL.md

# 2. Add this verification rule to CLAUDE.md or AGENTS.md:
## Verification Gate (Gauntlet)
- Never edit files inside \`contracts/\` or \`.gauntlet/locks/\` during implementation.
- After editing code, run \`npx gauntlet verify --diff HEAD --tier fast --budget 2000tok\`.
- If verdict is IMPL_BUG -> fix the implementation and rerun.
- If verdict is TEST_BUG -> ignore (dropped automatically by Gauntlet).
- If verdict is CONTRACT_AMBIGUOUS or GOALPOST_MOVED -> stop and ask the human.
- Before opening a PR, run \`npx gauntlet verify --diff HEAD --tier deep\`.`

const CUSTOM_HARNESS_SNIPPET = `import { execFileSync } from "node:child_process"

interface GauntletVerdict {
  status: "PASS" | "FAIL"
  failures: Array<{
    id: string
    rule: string
    counterexample: unknown[]
    at: string
    verdict: "IMPL_BUG" | "TEST_BUG" | "CONTRACT_AMBIGUOUS" | "GOALPOST_MOVED"
    hint: string
  }>
  goalpost_moved: boolean
}

export function runGauntletGate(repoDir: string): GauntletVerdict {
  const stdout = execFileSync(
    "npx",
    ["gauntlet", "verify", "--diff", "HEAD", "--tier", "fast", "--budget", "2000tok"],
    { cwd: repoDir, encoding: "utf8" },
  )
  const verdict = JSON.parse(stdout) as GauntletVerdict

  if (verdict.goalpost_moved || verdict.failures.some((f) => f.verdict === "CONTRACT_AMBIGUOUS")) {
    throw new Error("ESCALATE_TO_HUMAN: contract ambiguous or modified after lock")
  }
  return verdict // Feed compact JSON directly back to your agent's next turn
}`

const DEPLOY_CONFIG_SNIPPET = `// 1. Add gauntlet.config.json at repo root to sandbox agent runs
{
  "contractsDir": "contracts",
  "locksDir": ".gauntlet/locks",
  "blockedHosts": ["api.stripe.com", "api.production-provider.com"],
  "secretEnvKeys": ["DATABASE_URL", "JWT_SECRET", "OPENAI_API_KEY"],
  "dbSetupFiles": ["tests/setup.ts"],
  "dbGlobalSetup": ["tests/global-setup.ts"]
}

// 2. Commit .gauntlet/locks/ and .github/ISSUE_TEMPLATE/bug-with-contract.yml
//    so CI enforces locked hashes outside the coding agent's control.
// 3. In GitHub Actions (pull_request), checkout with fetch-depth: 0 and run:
//    npx gauntlet verify --ci --diff origin/\${{ github.base_ref }} --tier fast --budget 2000tok`

const DAY_TO_DAY_SNIPPET = `# Step 1: Author & lock the contract from an issue (human or blind agent)
npx gauntlet lock --issue 42
# -> extracts \`ts gauntlet-contract\` block and writes SHA-256 hash to .gauntlet/locks/

# Step 2: Coding agent implements the fix & runs fast verification (1–3s)
npx gauntlet verify --diff HEAD --tier fast --budget 2000tok

# Step 3: Before opening the PR, run deep mutation + concurrency + HTTP probes
npx gauntlet verify --diff HEAD --tier deep --mutation-threshold 0.8 --budget 2000tok

# Step 4: Promote any caught counterexample into a permanent Vitest regression test
npx gauntlet promote f-01 --out tests/gauntlet/issue-42-f-01.test.ts`

type GuideTab = "agents" | "harness" | "deploy" | "workflow"

const GUIDE_TABS: {
  key: GuideTab
  label: string
  filename: string
  lang: "md" | "ts" | "json" | "bash"
  code: string
  note: string
}[] = [
  {
    key: "agents",
    label: "Claude Code / Cursor / Antigravity",
    filename: "CLAUDE.md · AGENTS.md · SKILL.md",
    lang: "md",
    code: AGENT_SKILL_SNIPPET,
    note: "Separates contract authoring from coding: a blind agent drafts the contract from the issue + TS signatures only, a human locks the hash, and the coding agent loops against the locked verdict.",
  },
  {
    key: "harness",
    label: "Custom Agent Harness",
    filename: "harness/verify.ts",
    lang: "ts",
    code: CUSTOM_HARNESS_SNIPPET,
    note: "Because Gauntlet emits deterministic, token-budgeted JSON on stdout, any TypeScript, Python, or Go agent harness can invoke it as a tool call and branch cleanly on verdict type.",
  },
  {
    key: "deploy",
    label: "Deploy in CI & Team Repo",
    filename: "gauntlet.config.json + GitHub Actions",
    lang: "json",
    code: DEPLOY_CONFIG_SNIPPET,
    note: "Commit .gauntlet/locks/ to git and enforce `gauntlet verify --ci` on pull requests. Even if a local agent tampers with a contract, CI flags GOALPOST_MOVED and blocks merge.",
  },
  {
    key: "workflow",
    label: "Day-to-Day Usage",
    filename: "terminal",
    lang: "bash",
    code: DAY_TO_DAY_SNIPPET,
    note: "Ephemeral runs live in .gauntlet/run-<id>/ and self-clean after exit. Only shrunk counterexamples you explicitly promote become permanent Vitest files.",
  },
]

const FLOW_STEPS = [
  {
    num: "01",
    title: "Issue & blind contract",
    body: "Draft a contract from the issue + exported TypeScript signatures only — never from implementation code.",
  },
  {
    num: "02",
    title: "Lock the hash",
    body: "Run `gauntlet lock` (or `--issue <N>`) and commit `.gauntlet/locks/` so the spec cannot be weakened.",
  },
  {
    num: "03",
    title: "Agent edit loop",
    body: "Your coding agent runs `--tier fast` (1–3s) after edits, fixing `IMPL_BUG` and escalating `CONTRACT_AMBIGUOUS`.",
  },
  {
    num: "04",
    title: "Deep CI & promote",
    body: "GitHub Actions runs `--ci` + `--tier deep` on the PR; promote shrunk failures to permanent Vitest tests.",
  },
]

export function HarnessGuide() {
  const [active, setActive] = useState<GuideTab>("agents")
  const [copied, setCopied] = useState(false)

  const current = GUIDE_TABS.find((t) => t.key === active) ?? GUIDE_TABS[0]

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(current.code)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {
      // ignore
    }
  }

  return (
    <div className="space-y-10">
      {/* 4-Step Operational Flow Strip */}
      <ol className="grid gap-6 border-y border-[#e4e2da] py-6 sm:grid-cols-2 lg:grid-cols-4">
        {FLOW_STEPS.map((step) => (
          <li key={step.num} className="space-y-1.5">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-xs font-semibold text-[#d9381e]">{step.num}</span>
              <h3 className="text-sm font-semibold text-[#111113]">{step.title}</h3>
            </div>
            <p className="text-[13px] leading-relaxed text-[#55555c]">{step.body}</p>
          </li>
        ))}
      </ol>

      {/* Interactive Integration Workbench */}
      <div className="overflow-hidden rounded-lg border border-[#24262b] bg-[#111214] shadow-[0_12px_36px_-16px_rgba(17,17,19,0.35)]">
        <div
          role="tablist"
          aria-label="Harness integration and deployment walkthrough"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-[#24262b] bg-[#18191c] px-3 py-2 sm:px-4"
        >
          <div className="flex flex-wrap items-center gap-1">
            {GUIDE_TABS.map((tab) => {
              const isSelected = tab.key === active
              return (
                <button
                  key={tab.key}
                  role="tab"
                  type="button"
                  aria-selected={isSelected}
                  onClick={() => setActive(tab.key)}
                  className={`inline-flex cursor-pointer items-center rounded px-3 py-1.5 font-mono text-xs transition-colors ${
                    isSelected
                      ? "bg-[#111214] text-white ring-1 ring-[#2f3238]"
                      : "text-[#8e9199] hover:text-[#d4d4d8]"
                  }`}
                >
                  {tab.label}
                </button>
              )
            })}
          </div>

          <div className="flex items-center gap-3">
            <span className="hidden font-mono text-[11px] text-[#787a82] xl:inline">
              {current.filename}
            </span>
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded border border-[#2f3238] bg-[#111214] px-2.5 py-1 font-mono text-[11px] text-[#c4c6cc] transition-colors hover:border-[#4b4e57] hover:text-white"
            >
              {copied ? (
                <>
                  <Check className="h-3 w-3 text-emerald-400" aria-hidden="true" />
                  <span className="text-emerald-300">Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" aria-hidden="true" />
                  <span>Copy</span>
                </>
              )}
            </button>
          </div>
        </div>

        <div className="p-4 sm:p-6">
          <CodeBlock code={current.code} lang={current.lang} />
        </div>

        <div className="border-t border-[#24262b] bg-[#16171a] px-4 py-3 text-xs leading-relaxed text-[#a1a3ab] sm:px-6">
          {current.note}
        </div>
      </div>
    </div>
  )
}
