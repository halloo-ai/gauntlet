import { ArrowUpRight, Star } from "lucide-react"
import { CliTabs } from "@/components/CliTabs"
import { CopyCommand } from "@/components/CopyCommand"
import { GauntletLogo } from "@/components/GauntletLogo"
import { HarnessGuide } from "@/components/HarnessGuide"
import { Navbar } from "@/components/Navbar"
import { WalkthroughTabs } from "@/components/WalkthroughTabs"

const REPO_URL = "https://github.com/halloo-ai/gauntlet"
const ISSUES_URL = `${REPO_URL}/issues`
const CONTRIBUTING_URL = `${REPO_URL}/blob/main/CONTRIBUTING.md`
const LICENSE_URL = `${REPO_URL}/blob/main/LICENSE`
const SKILL_URL = `${REPO_URL}/blob/main/skills/gauntlet-contract/SKILL.md`

async function getGitHubStars(): Promise<number | null> {
  try {
    const res = await fetch("https://api.github.com/repos/halloo-ai/gauntlet", {
      headers: {
        Accept: "application/vnd.github+json",
      },
      next: { revalidate: 3600 },
    })
    if (!res.ok) return null
    const data = (await res.json()) as { stargazers_count?: unknown }
    return typeof data.stargazers_count === "number" ? data.stargazers_count : null
  } catch {
    return null
  }
}

const FAILURES = [
  {
    num: "01",
    title: "The agent grades its own homework",
    body: "The same model writes the code and the test, encoding the exact same misunderstanding into both.",
  },
  {
    num: "02",
    title: "Happy-path tests mirror the implementation",
    body: "Agents write expect(add(2, 2)).toBe(4) because it is cheap. Nothing checks whether the test would fail if the code were broken.",
  },
  {
    num: "03",
    title: "Moving the goalposts",
    body: "When a test fails, the easiest fix for an agent is to weaken the assertion. Traditional test runners cannot tell a real fix from a watered-down test.",
  },
  {
    num: "04",
    title: "Output built for eyes, not context windows",
    body: "A 400-line ANSI stack trace burns tokens and buries the one fact the agent needs: which input broke which rule.",
  },
  {
    num: "05",
    title: "Brittle test debt",
    body: "Agents generate hundreds of tests pinning today's implementation. Every refactor breaks them, and the next agent fixes them by deleting assertions.",
  },
]

const PRINCIPLES = [
  {
    title: "Contract before code",
    practice:
      "A short contract (invariants, forbidden behavior, declared diffs vs. base commit) is SHA-256 hashed and locked before the run.",
    fixes: "Grading own homework, moving goalposts",
  },
  {
    title: "Diff-scoped",
    practice:
      "Reads git diff, maps hunks via the TypeScript compiler API to changed exports and direct callers, and runs only that surface.",
    fixes: "Slow full-suite runs, irrelevant noise",
  },
  {
    title: "Tests proven to bite",
    practice:
      "Every check is tested against line-scoped mutants of the changed code; weak contracts fail the mutation gate.",
    fixes: "Happy-path tests that mirror the code",
  },
  {
    title: "Old code is the oracle",
    practice:
      "Checks out the base commit in a detached git worktree, runs the same inputs against old & new side by side, and flags undeclared diffs.",
    fixes: "Silent regressions",
  },
  {
    title: "Adversarial inputs",
    practice:
      "Synthesizes property generators from TypeScript types & Zod schemas, blended with -0, NaN, __proto__, circular refs, DST dates, and huge/empty values.",
    fixes: "Missing edge cases",
  },
  {
    title: "Ephemeral by default",
    practice:
      "Runs live in .gauntlet/run-<id>/ and are deleted after exit; only shrunk failing counterexamples are promoted to permanent tests.",
    fixes: "Test debt",
  },
  {
    title: "Verdicts for context windows",
    practice:
      "Compact JSON capped by --budget <N>tok: broken rule, shrunk counterexample, file:line, and fixed classification.",
    fixes: "Wasted context, buried signal",
  },
]

const TIERS = [
  {
    name: "fast",
    latency: "1–3s",
    topBorder: "border-t-[#e4e4e7]",
    command: "npx gauntlet verify --diff HEAD --tier fast",
    summary: "Default inner loop on every agent edit.",
    bullets: [
      "Static anti-cheat AST guard & lock hash verification",
      "Diff scoping via TypeScript compiler API",
      "Adversarial property search + worktree old-vs-new oracle",
      "Headless uiContract fuzzing & semantic a11y checks",
    ],
  },
  {
    name: "deep",
    latency: "15–45s",
    topBorder: "border-t-[#e5482e]",
    command: "npx gauntlet verify --diff HEAD --tier deep",
    summary: "Pre-merge and pull request verification.",
    bullets: [
      "Everything in fast tier",
      "Line-scoped Stryker mutation gate (with AST fallback)",
      "fc.scheduler() async interleaving search (concurrent: true)",
      "In-Node HTTP route adversarial probes",
    ],
  },
  {
    name: "visual",
    latency: "5–20s",
    topBorder: "border-t-[#52545c]",
    command: "npx gauntlet verify --tier visual --url http://localhost:3000",
    summary: "Real browser checks for UI changes.",
    bullets: [
      "Headless Chromium via playwright-core",
      "Desktop/mobile & light/dark matrix checks",
      "Horizontal overflow, overlapping overlays & broken images",
      "Console/page errors, copy rules & optional screenshots",
    ],
  },
]

export default async function HomePage() {
  const stars = await getGitHubStars()

  return (
    <div className="min-h-screen bg-[#0b0c0e] text-[#f3f4f6]">
      <Navbar repoUrl={REPO_URL} stars={stars} />

      <main>
        {/* Asymmetric Hero */}
        <section className="border-b border-[#1f2228]">
          <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-24 lg:px-8">
            <div className="grid items-start gap-12 lg:grid-cols-12 lg:gap-10">
              {/* Left Column */}
              <div className="lg:col-span-7">
                <p className="font-mono text-xs uppercase tracking-[0.14em] text-[#787a82]">
                  gauntlet-verify · v0.2.0 · MIT License
                </p>

                <h1 className="mt-5 text-4xl font-semibold tracking-[-0.035em] text-[#f3f4f6] sm:text-5xl lg:text-[56px] lg:leading-[1.06]">
                  Adversarial verification for AI coding agents.
                </h1>

                <p className="mt-6 max-w-xl text-base leading-relaxed text-[#9ca3af] sm:text-lg">
                  Zero-config on day one via <code className="font-mono text-[#e4e4e7]">npx gauntlet init</code> —
                  a warm daemon runs incremental TypeScript, affected Vitest tests, an in-memory
                  ternary mutator (~787ms warm), and a veto-only System-One judge with Loop 2
                  AppSec escalation. Opt in to locked contracts for high-assurance invariants.
                </p>

                <div className="mt-8 max-w-lg">
                  <CopyCommand command="npm install -D gauntlet-verify vitest typescript" />
                </div>

                <div className="mt-6 flex flex-wrap items-center gap-3">
                  <a
                    href="#walkthrough"
                    className="inline-flex items-center gap-2 rounded-md bg-[#f3f4f6] px-4 py-2.5 text-sm font-medium text-[#0b0c0e] transition-colors hover:bg-white"
                  >
                    <span>Read the walkthrough</span>
                  </a>
                  <a
                    href={REPO_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 rounded-md border border-[#272a32] bg-[#14161a] px-4 py-2.5 text-sm font-medium text-[#f3f4f6] transition-colors hover:border-[#4b4e57] hover:bg-[#1a1d23]"
                  >
                    <Star className="h-4 w-4 text-[#e5482e]" aria-hidden="true" />
                    <span>Star on GitHub</span>
                    {stars !== null && (
                      <span className="font-mono text-xs text-[#9ca3af]">
                        {stars.toLocaleString()}
                      </span>
                    )}
                  </a>
                  <a
                    href={SKILL_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2 py-2.5 font-mono text-xs text-[#9ca3af] underline decoration-[#2f3238] underline-offset-4 transition-colors hover:text-[#f3f4f6] hover:decoration-[#787a82]"
                  >
                    <span>Blind Contract Skill</span>
                    <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </a>
                </div>
              </div>

              {/* Right Column: Live Terminal Verdict */}
              <div className="lg:col-span-5">
                <div className="overflow-hidden rounded-lg border border-[#24262b] bg-[#111214] text-[#e4e4e7]">
                  <div className="flex items-center justify-between border-b border-[#24262b] bg-[#16181c] px-4 py-2.5 font-mono text-[11px] text-[#8e9199]">
                    <span>gauntlet verify --diff HEAD --tier fast</span>
                    <span className="text-[#fb7185]">FAIL · 1412ms</span>
                  </div>
                  <div className="space-y-3 p-4 font-mono text-[12px] leading-relaxed">
                    <div className="text-[#787a82]">
                      <span className="text-[#ff8a65]">$</span> npx gauntlet verify --diff HEAD
                      --budget 2000tok
                    </div>
                    <div className="space-y-1 border-l-2 border-[#e5482e] pl-3 text-[11.5px]">
                      <div>
                        <span className="text-[#93c5fd]">&quot;status&quot;</span>:{" "}
                        <span className="font-semibold text-[#fb7185]">&quot;FAIL&quot;</span>,
                      </div>
                      <div>
                        <span className="text-[#93c5fd]">&quot;contract_hash&quot;</span>:{" "}
                        <span className="text-[#a7f3d0]">&quot;a91f4815db40&quot;</span>,
                      </div>
                      <div>
                        <span className="text-[#93c5fd]">&quot;verdict&quot;</span>:{" "}
                        <span className="font-semibold text-[#fb7185]">&quot;IMPL_BUG&quot;</span>,
                      </div>
                      <div>
                        <span className="text-[#93c5fd]">&quot;rule&quot;</span>:{" "}
                        <span className="text-[#a7f3d0]">&quot;never above original&quot;</span>,
                      </div>
                      <div>
                        <span className="text-[#93c5fd]">&quot;counterexample&quot;</span>: [
                        {"{"}{" "}
                        <span className="text-[#93c5fd]">&quot;subtotal&quot;</span>:{" "}
                        <span className="text-[#fcd34d]">100</span>,{" "}
                        <span className="text-[#93c5fd]">&quot;discountPct&quot;</span>:{" "}
                        <span className="text-[#fcd34d]">-10</span> {"}"}],
                      </div>
                      <div>
                        <span className="text-[#93c5fd]">&quot;got&quot;</span>: {"{"}{" "}
                        <span className="text-[#93c5fd]">&quot;total&quot;</span>:{" "}
                        <span className="text-[#fcd34d]">110</span> {"}"},
                      </div>
                      <div>
                        <span className="text-[#93c5fd]">&quot;at&quot;</span>:{" "}
                        <span className="text-[#a7f3d0]">&quot;src/pricing.ts:12&quot;</span>,
                      </div>
                      <div>
                        <span className="text-[#93c5fd]">&quot;goalpost_moved&quot;</span>:{" "}
                        <span className="text-[#c4b5fd]">false</span>
                      </div>
                    </div>
                    <div className="flex items-center justify-between border-t border-[#24262b] pt-2.5 text-[11px] text-[#787a82]">
                      <span>1 contract · 0 dropped test bugs</span>
                      <span>190 / 2000 tok</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Gauntlet v2 Architecture Highlights */}
        <section className="border-b border-[#1f2228] bg-[#0e1013] py-10">
          <div className="mx-auto grid max-w-6xl gap-6 px-4 sm:grid-cols-3 sm:px-6 lg:px-8">
            <div className="rounded-md border border-[#1f2228] bg-[#111214] p-5">
              <p className="font-mono text-[11px] uppercase tracking-wider text-[#e5482e]">
                Warm Daemon · 787ms
              </p>
              <h3 className="mt-2 text-sm font-semibold text-[#f3f4f6]">
                Zero-config inner loop
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[#9ca3af]">
                Persistent TS Language Service, warm Vitest pool, and in-memory ternary mutator
                over Unix sockets or Windows named pipes.
              </p>
            </div>
            <div className="rounded-md border border-[#1f2228] bg-[#111214] p-5">
              <p className="font-mono text-[11px] uppercase tracking-wider text-[#e5482e]">
                System-One Judge · p50 219ms
              </p>
              <h3 className="mt-2 text-sm font-semibold text-[#f3f4f6]">
                Veto-only calibrated logprobs
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[#9ca3af]">
                Catches weakened tests, swallowed catches, and stubs on local RTX GPU / MLX /
                offline rules — 0/11 holdout false vetoes, 16/16 catch rate.
              </p>
            </div>
            <div className="rounded-md border border-[#1f2228] bg-[#111214] p-5">
              <p className="font-mono text-[11px] uppercase tracking-wider text-[#e5482e]">
                Loop 2 CoT · AppSec & Next.js
              </p>
              <h3 className="mt-2 text-sm font-semibold text-[#f3f4f6]">
                Escalated security & SSR review
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[#9ca3af]">
                High-risk diffs route to Loop 2 review for IDOR/RBAC, multi-tenant orgId queries,
                &quot;use client&quot; leaks, and webhook verification.
              </p>
            </div>
          </div>
        </section>

        {/* Why Gauntlet — Editorial Ledger */}
        <section id="why" className="border-b border-[#1f2228] py-16 sm:py-24">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="grid gap-10 lg:grid-cols-12">
              <div className="lg:col-span-4">
                <p className="font-mono text-xs uppercase tracking-[0.14em] text-[#e5482e]">
                  01 / Why Gauntlet
                </p>
                <h2 className="mt-3 text-2xl font-semibold tracking-[-0.025em] text-[#f3f4f6] sm:text-3xl">
                  Built for agents, not human test suites.
                </h2>
                <p className="mt-3 text-sm leading-relaxed text-[#9ca3af]">
                  Jest, Vitest, and pytest were designed for humans who write tests once and
                  maintain them for years. When AI coding agents run them instead, five failures
                  follow.
                </p>
              </div>

              <div className="lg:col-span-8">
                <ol className="divide-y divide-[#1f2228] border-y border-[#1f2228]">
                  {FAILURES.map((item) => (
                    <li
                      key={item.num}
                      className="grid gap-2 py-5 sm:grid-cols-12 sm:gap-6"
                    >
                      <span className="font-mono text-xs font-medium text-[#e5482e] sm:col-span-1 sm:pt-0.5">
                        {item.num}
                      </span>
                      <h3 className="text-[15px] font-semibold text-[#f3f4f6] sm:col-span-4">
                        {item.title}
                      </h3>
                      <p className="text-sm leading-relaxed text-[#9ca3af] sm:col-span-7">
                        {item.body}
                      </p>
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          </div>
        </section>

        {/* Interactive Walkthrough */}
        <section id="walkthrough" className="border-b border-[#1f2228] py-16 sm:py-24">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="mb-10 max-w-2xl">
              <p className="font-mono text-xs uppercase tracking-[0.14em] text-[#e5482e]">
                02 / Walkthrough
              </p>
              <h2 className="mt-3 text-2xl font-semibold tracking-[-0.025em] text-[#f3f4f6] sm:text-3xl">
                Lock the contract. Attack the diff.
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-[#9ca3af] sm:text-base">
                Declare invariants in TypeScript, lock the SHA-256 hash before editing, and get a
                token-budgeted verdict with minimal shrunk counterexamples.
              </p>
            </div>

            <WalkthroughTabs />
          </div>
        </section>

        {/* 7 Core Principles — Specification Table */}
        <section id="principles" className="border-b border-[#1f2228] py-16 sm:py-24">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="mb-10 max-w-2xl">
              <p className="font-mono text-xs uppercase tracking-[0.14em] text-[#e5482e]">
                03 / Core Principles
              </p>
              <h2 className="mt-3 text-2xl font-semibold tracking-[-0.025em] text-[#f3f4f6] sm:text-3xl">
                How Gauntlet closes the loopholes.
              </h2>
            </div>

            <div className="overflow-x-auto border-y border-[#1f2228]">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-[#1f2228] font-mono text-[11px] uppercase tracking-wider text-[#787a82]">
                    <th className="py-3 pr-6 font-medium">Principle</th>
                    <th className="py-3 pr-6 font-medium">What it means in practice</th>
                    <th className="py-3 font-medium">Failure it fixes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1a1d22] text-sm">
                  {PRINCIPLES.map((p) => (
                    <tr key={p.title} className="align-top">
                      <td className="whitespace-nowrap py-4 pr-6 font-semibold text-[#f3f4f6]">
                        {p.title}
                      </td>
                      <td className="py-4 pr-6 leading-relaxed text-[#9ca3af]">{p.practice}</td>
                      <td className="whitespace-nowrap py-4 font-mono text-xs text-[#787a82]">
                        {p.fixes}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>

        {/* 3 Verification Tiers — Architectural Columns */}
        <section id="tiers" className="border-b border-[#1f2228] py-16 sm:py-24">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="mb-10 max-w-2xl">
              <p className="font-mono text-xs uppercase tracking-[0.14em] text-[#e5482e]">
                04 / Verification Tiers
              </p>
              <h2 className="mt-3 text-2xl font-semibold tracking-[-0.025em] text-[#f3f4f6] sm:text-3xl">
                Seconds in the edit loop. Proof before merge.
              </h2>
            </div>

            <div className="grid gap-8 lg:grid-cols-3">
              {TIERS.map((tier) => (
                <div
                  key={tier.name}
                  className={`flex flex-col justify-between border-t-2 ${tier.topBorder} bg-[#111316] p-6 ring-1 ring-[#1f2228]`}
                >
                  <div>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-mono text-sm font-semibold text-[#f3f4f6]">
                        --tier {tier.name}
                      </span>
                      <span className="font-mono text-xs text-[#787a82]">{tier.latency}</span>
                    </div>

                    <p className="mt-2 text-sm text-[#9ca3af]">{tier.summary}</p>

                    <ul className="mt-5 space-y-2 border-t border-[#1f2228] pt-4 text-[13.5px] leading-relaxed text-[#d4d4d8]">
                      {tier.bullets.map((b) => (
                        <li key={b} className="flex items-start gap-2.5">
                          <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-[#e5482e]" />
                          <span>{b}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="mt-6">
                    <CopyCommand command={tier.command} compact />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Harness Integration, Deployment & Day-to-Day Usage */}
        <section id="integrate" className="border-b border-[#1f2228] py-16 sm:py-24">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="mb-10 max-w-2xl">
              <p className="font-mono text-xs uppercase tracking-[0.14em] text-[#e5482e]">
                05 / Harness &amp; Deployment
              </p>
              <h2 className="mt-3 text-2xl font-semibold tracking-[-0.025em] text-[#f3f4f6] sm:text-3xl">
                Wire into your agent harness, deploy to CI, and ship.
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-[#9ca3af] sm:text-base">
                Drop Gauntlet into Claude Code, Cursor, Antigravity, or your own custom agent loop,
                enforce locked hashes in GitHub Actions, and keep day-to-day verification fast.
              </p>
            </div>

            <HarnessGuide />
          </div>
        </section>

        {/* CLI, UI Contracts & CI */}
        <section id="cli" className="border-b border-[#1f2228] py-16 sm:py-24">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="mb-10 max-w-2xl">
              <p className="font-mono text-xs uppercase tracking-[0.14em] text-[#e5482e]">
                06 / Reference
              </p>
              <h2 className="mt-3 text-2xl font-semibold tracking-[-0.025em] text-[#f3f4f6] sm:text-3xl">
                CLI, UI contracts, and GitHub CI.
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-[#9ca3af] sm:text-base">
                Works alongside Claude Code, Antigravity, Cursor, Codex, and GitHub Actions so
                contracts stay locked outside the coding agent&apos;s control.
              </p>
            </div>

            <CliTabs />
          </div>
        </section>

        {/* Grounded Open-Source & Star CTA */}
        <section className="py-16 sm:py-20">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="flex flex-col justify-between gap-8 border border-[#24262b] bg-[#111316] p-8 sm:p-10 lg:flex-row lg:items-center">
              <div className="max-w-xl">
                <div className="flex items-center gap-3">
                  <GauntletLogo className="h-8 w-8" />
                  <span className="font-mono text-xs uppercase tracking-[0.14em] text-[#787a82]">
                    Open Source · MIT
                  </span>
                </div>
                <h2 className="mt-4 text-2xl font-semibold tracking-[-0.02em] text-[#f3f4f6]">
                  Try Gauntlet on your next agent PR.
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-[#9ca3af]">
                  If Gauntlet catches a regression your agent&apos;s tests missed, consider starring{" "}
                  <span className="font-mono text-[#f3f4f6]">halloo-ai/gauntlet</span> on GitHub so
                  more engineers can find it. Issues, contract examples, and PRs are welcome.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <a
                  href={REPO_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 rounded-md bg-[#f3f4f6] px-5 py-2.5 text-sm font-medium text-[#0b0c0e] transition-colors hover:bg-white"
                >
                  <Star className="h-4 w-4 text-[#e5482e]" aria-hidden="true" />
                  <span>Star halloo-ai/gauntlet</span>
                  {stars !== null && (
                    <span className="border-l border-[#0b0c0e]/20 pl-2 font-mono text-xs text-[#3f3f46]">
                      {stars.toLocaleString()}
                    </span>
                  )}
                </a>
                <a
                  href={CONTRIBUTING_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#272a32] bg-[#181b20] px-4 py-2.5 text-sm font-medium text-[#f3f4f6] transition-colors hover:border-[#4b4e57] hover:bg-[#1f2228]"
                >
                  <span>Contribute</span>
                  <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#1f2228] py-8">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 px-4 text-xs text-[#787a82] sm:flex-row sm:px-6 lg:px-8">
          <div className="flex items-center gap-2.5 font-mono">
            <GauntletLogo className="h-5 w-5" />
            <span className="text-[#f3f4f6]">gauntlet-verify</span>
            <span>·</span>
            <span>MIT License</span>
          </div>
          <div className="flex flex-wrap items-center gap-6">
            <a
              href={REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-[#f3f4f6]"
            >
              GitHub
            </a>
            <a
              href={ISSUES_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-[#f3f4f6]"
            >
              Issues
            </a>
            <a
              href={CONTRIBUTING_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-[#f3f4f6]"
            >
              Contributing
            </a>
            <a
              href={SKILL_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-[#f3f4f6]"
            >
              Blind Contract Skill
            </a>
            <a
              href="/llms.txt"
              className="font-mono transition-colors hover:text-[#f3f4f6]"
            >
              llms.txt
            </a>
            <a
              href={LICENSE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-[#f3f4f6]"
            >
              License
            </a>
          </div>
        </div>
      </footer>
    </div>
  )
}
