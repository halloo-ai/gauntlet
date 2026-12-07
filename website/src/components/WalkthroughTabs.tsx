"use client"

import { useState } from "react"
import { Check, Copy } from "lucide-react"
import { CodeBlock } from "./CodeBlock"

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
  num: string
  label: string
  filename: string
  lang: "ts" | "bash" | "json"
  code: string
  caption: string
}[] = [
  {
    key: "contract",
    num: "01",
    label: "Lock contract",
    filename: "contracts/applyDiscount.contract.ts",
    lang: "ts",
    code: CONTRACT_CODE,
    caption:
      "Declare invariants, forbidden behaviors, and allowed diffs before the agent edits code. Locking writes a SHA-256 hash into .gauntlet/locks/.",
  },
  {
    key: "run",
    num: "02",
    label: "Run diff-scoped verify",
    filename: "shell",
    lang: "bash",
    code: RUN_COMMANDS,
    caption:
      "Reads git diff, maps changed exports and direct callers via the TypeScript compiler API, and runs adversarial inputs against old vs. new code in a detached git worktree.",
  },
  {
    key: "verdict",
    num: "03",
    label: "Read JSON verdict",
    filename: "verdict.json · ~190 tokens",
    lang: "json",
    code: VERDICT_JSON,
    caption:
      "Capped by --budget 2000tok. No 400-line ANSI stack traces — only the broken rule, minimal shrunk counterexample, file:line, and fixed classification.",
  },
]

const VERDICTS = [
  {
    code: "IMPL_BUG",
    dot: "bg-[#d9381e]",
    meaning: "New code breaks a locked invariant, forbid rule, or mutation gate.",
    move: "Fix the implementation and rerun.",
  },
  {
    code: "TEST_BUG",
    dot: "bg-[#8a8a93]",
    meaning: "Auto-generated invalid input threw identically on the base commit.",
    move: "Dropped automatically by Gauntlet. No action.",
  },
  {
    code: "CONTRACT_AMBIGUOUS",
    dot: "bg-[#c27803]",
    meaning: "Old and new code differ where invariants pass and no changes() rule permits it.",
    move: "Stop and ask the human to clarify the spec.",
  },
  {
    code: "GOALPOST_MOVED",
    dot: "bg-[#6d28d9]",
    meaning: "The contract file was edited after its .gauntlet/locks/ hash was locked.",
    move: "Stop immediately. Human reviews contract_diff.",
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
    <div className="space-y-12">
      <div className="overflow-hidden rounded-lg border border-[#24262b] bg-[#111214] shadow-[0_12px_36px_-16px_rgba(17,17,19,0.35)]">
        {/* Workbench Tab Bar */}
        <div
          role="tablist"
          aria-label="Gauntlet verification workflow"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-[#24262b] bg-[#18191c] px-3 py-2 sm:px-4"
        >
          <div className="flex flex-wrap items-center gap-1">
            {STEPS.map((step) => {
              const isSelected = step.key === active
              return (
                <button
                  key={step.key}
                  role="tab"
                  type="button"
                  aria-selected={isSelected}
                  onClick={() => setActive(step.key)}
                  className={`inline-flex cursor-pointer items-center gap-2 rounded px-3 py-1.5 font-mono text-xs transition-colors ${
                    isSelected
                      ? "bg-[#111214] text-white ring-1 ring-[#2f3238]"
                      : "text-[#8e9199] hover:text-[#d4d4d8]"
                  }`}
                >
                  <span className={isSelected ? "text-[#ff6b4a]" : "text-[#5a5d66]"}>
                    {step.num}
                  </span>
                  <span>{step.label}</span>
                </button>
              )
            })}
          </div>

          <div className="flex items-center gap-3">
            <span className="hidden font-mono text-[11px] text-[#787a82] md:inline">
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

        {/* Code Body */}
        <div className="p-4 sm:p-6">
          <CodeBlock code={current.code} lang={current.lang} />
        </div>

        {/* Caption bar */}
        <div className="border-t border-[#24262b] bg-[#16171a] px-4 py-3 text-xs leading-relaxed text-[#a1a3ab] sm:px-6">
          {current.caption}
        </div>
      </div>

      {/* Verdict Classification Table */}
      <div>
        <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold tracking-tight text-[#111113]">
            Fixed verdicts, fixed agent moves
          </h3>
          <span className="font-mono text-xs text-[#6b6b73]">
            No ambiguous prose for an LLM to rationalize
          </span>
        </div>

        <div className="overflow-x-auto border-y border-[#e4e2da]">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-[#e4e2da] font-mono text-[11px] uppercase tracking-wider text-[#6b6b73]">
                <th className="py-3 pr-6 font-medium">Verdict</th>
                <th className="py-3 pr-6 font-medium">Meaning</th>
                <th className="py-3 font-medium">Agent&apos;s Next Move</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#eceae3]">
              {VERDICTS.map((v) => (
                <tr key={v.code} className="align-top">
                  <td className="whitespace-nowrap py-3.5 pr-6 font-mono text-xs font-semibold text-[#111113]">
                    <span className="inline-flex items-center gap-2">
                      <span className={`h-2 w-2 rounded-full ${v.dot}`} aria-hidden="true" />
                      {v.code}
                    </span>
                  </td>
                  <td className="py-3.5 pr-6 text-[13.5px] leading-relaxed text-[#4b4b52]">
                    {v.meaning}
                  </td>
                  <td className="py-3.5 text-[13.5px] font-medium text-[#111113]">{v.move}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
