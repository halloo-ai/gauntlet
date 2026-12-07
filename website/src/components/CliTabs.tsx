"use client"

import { useState } from "react"
import { Check, Copy, GitBranch, Layout, Terminal } from "lucide-react"

const CLI_CODE = `# Diff-scoped fast verification (1–3s)
npx gauntlet verify --diff HEAD --tier fast --budget 2000tok

# Deep verification: Stryker mutation gate + async interleaving + HTTP probes (15–45s)
npx gauntlet verify --diff HEAD --tier deep --mutation-threshold 0.8 --budget 2000tok

# Visual verification: real Chromium checks across desktop/mobile & light/dark
npx gauntlet verify --tier visual --url http://localhost:3000 --screenshots

# Lock a contract file or pull an embedded contract from a GitHub Issue
npx gauntlet lock contracts/applyDiscount.contract.ts
npx gauntlet lock --issue 42

# Inspect diff-scoped changed exports, direct callers, and matched contracts
npx gauntlet scope --diff HEAD`

const UI_CONTRACT_CODE = `import { uiContract, uiInvariant, forbid, fc } from "gauntlet-verify"
import { StatusCard } from "../src/components/StatusCard"

export default uiContract(StatusCard, {
  intent: "Render heading and count; toggle details without a11y violations",
  props: fc.record({
    title: fc.string({ minLength: 1 }),
    count: fc.nat(1000),
  }),
  invariants: [
    uiInvariant("shows count", (ctx) => ctx.text.includes(String(ctx.props.count))),
  ],
  forbid: [
    forbid.throws(),
    forbid.consoleError(),
    forbid.brokenText(),
    forbid.a11yViolations(),
  ],
})`

const CI_CODE = `# .github/workflows/gauntlet.yml
name: Gauntlet Verification
on: [pull_request]

jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0 # Required for diff scoping & worktree oracle
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - run: npx gauntlet verify --ci --diff origin/\${{ github.base_ref }} --tier fast --budget 2000tok`

type TabKey = "cli" | "ui" | "ci"

const TABS: {
  key: TabKey
  label: string
  icon: typeof Terminal
  code: string
  note: string
}[] = [
  {
    key: "cli",
    label: "CLI Reference",
    icon: Terminal,
    code: CLI_CODE,
    note: "Works out of the box with Vitest + TypeScript. Optional gauntlet.config.json lets you configure contractsDir, blockedHosts, secretEnvKeys, and DB setup hooks.",
  },
  {
    key: "ui",
    label: "UI & Browser Contracts",
    icon: Layout,
    code: UI_CONTRACT_CODE,
    note: "Headless happy-dom prop fuzzing + semantic accessible-name / broken-text checks in fast tier, plus real Playwright Chromium layout geometry & screenshots in visual tier.",
  },
  {
    key: "ci",
    label: "Blind Contract Skill & CI",
    icon: GitBranch,
    code: CI_CODE,
    note: "Pair with skills/gauntlet-contract/SKILL.md so a separate blind agent drafts contracts strictly from the GitHub issue + exported TS signatures without reading implementation code.",
  },
]

export function CliTabs() {
  const [active, setActive] = useState<TabKey>("cli")
  const [copied, setCopied] = useState(false)

  const current = TABS.find((t) => t.key === active) ?? TABS[0]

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
    <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950/90">
      <div
        role="tablist"
        aria-label="CLI, UI Contracts, and CI setup"
        className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/60 px-3 py-2.5 sm:px-4"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          {TABS.map((tab) => {
            const Icon = tab.icon
            const isSelected = tab.key === active
            return (
              <button
                key={tab.key}
                role="tab"
                type="button"
                aria-selected={isSelected}
                onClick={() => setActive(tab.key)}
                className={`inline-flex cursor-pointer items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors sm:text-sm ${
                  isSelected
                    ? "bg-amber-400/15 text-amber-200 ring-1 ring-amber-400/40"
                    : "text-zinc-400 hover:bg-zinc-800/80 hover:text-zinc-200"
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{tab.label}</span>
              </button>
            )
          })}
        </div>

        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300 transition-colors hover:border-zinc-700 hover:text-white"
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              <span className="text-emerald-300">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>

      <div className="overflow-x-auto p-4 sm:p-6">
        <pre className="font-mono text-xs leading-relaxed text-zinc-200 sm:text-[13px]">
          <code>{current.code}</code>
        </pre>
      </div>

      <div className="border-t border-zinc-800/80 bg-zinc-900/40 px-4 py-3 text-xs text-zinc-400 sm:px-6 sm:text-sm">
        {current.note}
      </div>
    </div>
  )
}
