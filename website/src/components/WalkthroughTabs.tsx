"use client"

import { useState } from "react"
import { Check, Copy, FileCode2, FileJson, Terminal } from "lucide-react"

const CONTRACT_CODE = `import { contract, invariant, forbid, changes, fc } from "gauntlet-verify"
import { applyDiscount } from "../src/pricing"

export default contract(applyDiscount, {
  intent: "Apply a percentage discount; cap total discount at 50%",
  inputs: () => [
    fc.record({
      subtotal: fc.double({ min: 0, max: 10_000, noNaN: true }),
      discountPct: fc.double({ min: -50, max: 150, noNaN: true }),
    }),
  ],
  invariants: [
    invariant("never negative", (r) => r.total >= 0),
    invariant("never above original", (r, [cart]) => r.total <= cart.subtotal),
    invariant("cap holds at 50%", (r, [cart]) => r.total >= cart.subtotal * 0.5),
  ],
  forbid: [
    forbid.throws({ except: ["InvalidCouponError"] }),
    forbid.mutatesInput(),
  ],
  changes: [
    changes.only("total", "when discountPct > 50"),
  ],
})`

const RUN_COMMANDS = `# 1. Lock the contract hash (or extract directly from a GitHub Issue)
npx gauntlet lock contracts/applyDiscount.contract.ts
# or: npx gauntlet lock --issue 42

# 2. Run diff-scoped adversarial verification
npx gauntlet verify --diff HEAD --tier fast --budget 2000tok

# 3. Promote any shrunk counterexample into a permanent Vitest regression test
npx gauntlet promote f-01 --out tests/gauntlet/apply-discount-f-01.test.ts`

const VERDICT_JSON = `{
  "status": "FAIL",
  "tier": "fast",
  "contract_hash": "a91f4815db40",
  "contracts_run": ["contracts/applyDiscount.contract.ts"],
  "failures": [
    {
      "id": "f-01",
      "rule": "never above original",
      "counterexample": [{ "subtotal": 100, "discountPct": -10 }],
      "got": { "total": 110 },
      "at": "src/pricing.ts:12",
      "verdict": "IMPL_BUG",
      "hint": "Invariant \\"never above original\\" returned false"
    }
  ],
  "dropped_test_bugs": 0,
  "mutation_score": null,
  "undeclared_diffs": 0,
  "goalpost_moved": false,
  "ms": 1412
}`

type StepKey = "contract" | "run" | "verdict"

const STEPS: {
  key: StepKey
  label: string
  filename: string
  icon: typeof FileCode2
  code: string
  caption: string
}[] = [
  {
    key: "contract",
    label: "1. Write & Lock Contract",
    filename: "contracts/applyDiscount.contract.ts",
    icon: FileCode2,
    code: CONTRACT_CODE,
    caption:
      "Declare invariants, forbidden behaviors, and allowed diffs before the agent edits code. Locking writes a SHA-256 hash into .gauntlet/locks/.",
  },
  {
    key: "run",
    label: "2. Run Diff-Scoped Verify",
    filename: "terminal",
    icon: Terminal,
    code: RUN_COMMANDS,
    caption:
      "Gauntlet reads git diff, maps changed exports and direct callers via the TypeScript compiler API, and runs adversarial inputs against old vs. new code in a detached git worktree.",
  },
  {
    key: "verdict",
    label: "3. Read JSON Verdict",
    filename: "verdict.json (~190 tokens)",
    icon: FileJson,
    code: VERDICT_JSON,
    caption:
      "Capped by --budget 2000tok. No 400-line ANSI stack traces — just the broken invariant, minimal shrunk counterexample, file:line, and fixed classification.",
  },
]

const VERDICTS = [
  {
    code: "IMPL_BUG",
    badgeClass: "border-rose-500/30 bg-rose-500/10 text-rose-300",
    meaning: "New code breaks a locked invariant, forbid rule, or mutation gate.",
    move: "Fix the implementation and rerun.",
  },
  {
    code: "TEST_BUG",
    badgeClass: "border-zinc-700 bg-zinc-800/80 text-zinc-300",
    meaning: "Auto-generated invalid input threw identically on the base commit.",
    move: "Dropped automatically by Gauntlet — no agent action.",
  },
  {
    code: "CONTRACT_AMBIGUOUS",
    badgeClass: "border-amber-500/30 bg-amber-500/10 text-amber-300",
    meaning: "Old and new code differ where invariants pass and no changes() rule permits it.",
    move: "Stop and ask the human to clarify the spec.",
  },
  {
    code: "GOALPOST_MOVED",
    badgeClass: "border-violet-500/30 bg-violet-500/10 text-violet-300",
    meaning: "The contract file was edited after its .gauntlet/locks/ hash was locked.",
    move: "Stop immediately — human reviews contract_diff.",
  },
]

export function WalkthroughTabs() {
  const [active, setActive] = useState<StepKey>("contract")
  const [copied, setCopied] = useState(false)

  const current = STEPS.find((s) => s.key === active) ?? STEPS[0]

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
    <div className="space-y-8">
      <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950/90 shadow-2xl shadow-black/40">
        {/* Step Tabs */}
        <div
          role="tablist"
          aria-label="Gauntlet verification workflow"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/60 px-3 py-2.5 sm:px-4"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            {STEPS.map((step) => {
              const Icon = step.icon
              const isSelected = step.key === active
              return (
                <button
                  key={step.key}
                  role="tab"
                  type="button"
                  aria-selected={isSelected}
                  onClick={() => setActive(step.key)}
                  className={`inline-flex cursor-pointer items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors sm:text-sm ${
                    isSelected
                      ? "bg-amber-400/15 text-amber-200 ring-1 ring-amber-400/40"
                      : "text-zinc-400 hover:bg-zinc-800/80 hover:text-zinc-200"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{step.label}</span>
                </button>
              )
            })}
          </div>

          <div className="flex items-center gap-3">
            <span className="hidden font-mono text-xs text-zinc-500 md:inline">
              {current.filename}
            </span>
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
        </div>

        {/* Code Body */}
        <div className="overflow-x-auto p-4 sm:p-6">
          <pre className="font-mono text-xs leading-relaxed text-zinc-200 sm:text-[13px]">
            <code>{current.code}</code>
          </pre>
        </div>

        {/* Caption bar */}
        <div className="border-t border-zinc-800/80 bg-zinc-900/40 px-4 py-3 text-xs text-zinc-400 sm:px-6 sm:text-sm">
          {current.caption}
        </div>
      </div>

      {/* Verdict Classifications */}
      <div>
        <div className="mb-4 flex items-baseline justify-between gap-4">
          <h3 className="text-base font-semibold text-zinc-100">
            Fixed Verdicts, Fixed Agent Moves
          </h3>
          <span className="font-mono text-xs text-zinc-500">No ambiguous prose to rationalize</span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {VERDICTS.map((v) => (
            <div
              key={v.code}
              className="flex flex-col justify-between rounded-xl border border-zinc-800 bg-zinc-900/40 p-4"
            >
              <div>
                <span
                  className={`inline-block rounded-md border px-2 py-0.5 font-mono text-xs font-semibold ${v.badgeClass}`}
                >
                  {v.code}
                </span>
                <p className="mt-3 text-xs leading-relaxed text-zinc-400">{v.meaning}</p>
              </div>
              <p className="mt-4 border-t border-zinc-800/80 pt-3 text-xs font-medium text-zinc-200">
                → {v.move}
              </p>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
