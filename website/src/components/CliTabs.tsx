"use client"

import { useState } from "react"
import { Check, Copy } from "lucide-react"
import { CodeBlock } from "./CodeBlock"

const CLI_CODE = `# Zero-config setup: installs Claude Code Stop hook + .mcp.json
npx gauntlet init

# Sub-second warm inner loop (zero .contract.ts files required)
npx gauntlet verify --zero-config --diff HEAD --budget 1200tok

# Pre-PR loop with Loop 2 AppSec & Next.js CoT escalation
npx gauntlet verify --zero-config --loop pre-pr --diff origin/main --budget 1800tok

# Locked-contract fast/deep/visual verification
npx gauntlet verify --diff HEAD --tier fast --budget 2000tok
npx gauntlet verify --diff HEAD --tier deep --mutation-threshold 0.8 --budget 2000tok
npx gauntlet verify --tier visual --url http://localhost:3000 --screenshots

# Lock a contract file or pull an embedded contract from a GitHub Issue
npx gauntlet lock contracts/applyDiscount.contract.ts
npx gauntlet lock --issue 42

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
  lang: "bash" | "ts" | "yaml"
  code: string
  note: string
}[] = [
  {
    key: "cli",
    label: "CLI Reference",
    lang: "bash",
    code: CLI_CODE,
    note: "Works out of the box with Vitest + TypeScript. Optional gauntlet.config.json lets you configure contractsDir, blockedHosts, secretEnvKeys, and DB setup hooks.",
  },
  {
    key: "ui",
    label: "UI & Browser Contracts",
    lang: "ts",
    code: UI_CONTRACT_CODE,
    note: "Headless happy-dom prop fuzzing + semantic accessible-name / broken-text checks in fast tier, plus real Playwright Chromium layout geometry & screenshots in visual tier.",
  },
  {
    key: "ci",
    label: "GitHub Actions & Blind Skill",
    lang: "yaml",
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
    <div className="overflow-hidden rounded-lg border border-[#24262b] bg-[#111214] shadow-[0_12px_36px_-16px_rgba(17,17,19,0.35)]">
      <div
        role="tablist"
        aria-label="CLI, UI Contracts, and CI setup"
        className="flex flex-wrap items-center justify-between gap-2 border-b border-[#24262b] bg-[#18191c] px-3 py-2 sm:px-4"
      >
        <div className="flex flex-wrap items-center gap-1">
          {TABS.map((tab) => {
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

      <div className="p-4 sm:p-6">
        <CodeBlock code={current.code} lang={current.lang} />
      </div>

      <div className="border-t border-[#24262b] bg-[#16171a] px-4 py-3 text-xs leading-relaxed text-[#a1a3ab] sm:px-6">
        {current.note}
      </div>
    </div>
  )
}
