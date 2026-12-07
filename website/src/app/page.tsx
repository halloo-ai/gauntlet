import {
  ArrowRight,
  Bug,
  Cpu,
  Eye,
  FileWarning,
  Flame,
  GitCommitHorizontal,
  GitFork,
  GitPullRequest,
  Lock,
  Scale,
  ShieldCheck,
  Sparkles,
  Star,
  Timer,
  Trash2,
  Zap,
} from "lucide-react"
import { CliTabs } from "@/components/CliTabs"
import { CopyCommand } from "@/components/CopyCommand"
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
    body: "The same model writes both the code and the test, encoding the exact same misunderstanding into both.",
  },
  {
    num: "02",
    title: "Happy-path tests mirror the code",
    body: "Agents write expect(add(2, 2)).toBe(4) because it is cheap. Nothing checks whether the test would actually fail if the code broke.",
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
    icon: Lock,
    title: "Contract before code",
    practice:
      "A short contract (invariants, forbidden behavior, declared diffs vs. base commit) is SHA-256 hashed and locked before the run.",
    fixes: "Grading own homework & moving goalposts",
  },
  {
    icon: GitCommitHorizontal,
    title: "Diff-scoped execution",
    practice:
      "Reads git diff, maps hunks via the TypeScript compiler API to changed exports and direct callers, and runs only that surface.",
    fixes: "Slow full-suite runs & irrelevant noise",
  },
  {
    icon: Flame,
    title: "Tests proven to bite",
    practice:
      "Every check is tested against line-scoped mutants of the changed code; weak contracts fail the mutation gate.",
    fixes: "Happy-path tests that mirror code",
  },
  {
    icon: Scale,
    title: "Old code is the oracle",
    practice:
      "Checks out the base commit in a detached git worktree, runs the same inputs against old & new side by side, and flags undeclared diffs.",
    fixes: "Silent behavioral regressions",
  },
  {
    icon: Bug,
    title: "Adversarial inputs",
    practice:
      "Synthesizes property generators from TypeScript types & Zod schemas, blended with -0, NaN, __proto__, circular refs, DST dates, and huge/empty values.",
    fixes: "Missed boundary & edge cases",
  },
  {
    icon: Trash2,
    title: "Ephemeral by default",
    practice:
      "Runs live in .gauntlet/run-<id>/ and are deleted after exit; only shrunk failing counterexamples are promoted to permanent tests.",
    fixes: "Accumulating brittle test debt",
  },
  {
    icon: FileWarning,
    title: "Verdicts for context windows",
    practice:
      "Compact JSON capped by --budget <N>tok: broken rule, shrunk counterexample, file:line, and fixed classification.",
    fixes: "Wasted context & buried signal",
  },
]

const TIERS = [
  {
    name: "fast",
    latency: "1–3s",
    icon: Zap,
    accent: "text-emerald-400 border-emerald-500/30 bg-emerald-500/10",
    command: "npx gauntlet verify --diff HEAD --tier fast",
    summary: "Run on every agent edit loop.",
    bullets: [
      "Static anti-cheat AST guard & lock hash check",
      "Diff scoping via TypeScript compiler API",
      "Adversarial property search + worktree old-vs-new oracle",
      "Headless uiContract fuzzing & semantic a11y checks",
    ],
  },
  {
    name: "deep",
    latency: "15–45s",
    icon: Cpu,
    accent: "text-amber-400 border-amber-500/30 bg-amber-500/10",
    command: "npx gauntlet verify --diff HEAD --tier deep",
    summary: "Run before opening a PR or in CI.",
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
    icon: Eye,
    accent: "text-sky-400 border-sky-500/30 bg-sky-500/10",
    command: "npx gauntlet verify --tier visual --url http://localhost:3000",
    summary: "Run on UI & frontend changes.",
    bullets: [
      "Real headless Chromium via playwright-core",
      "Desktop/mobile & light/dark matrix checks",
      "Horizontal overflow, overlapping overlays & broken images",
      "Console/page errors, copy rules & optional screenshots",
    ],
  },
]

export default async function HomePage() {
  const stars = await getGitHubStars()

  return (
    <div className="min-h-screen bg-[#09090b] text-zinc-100">
      <Navbar repoUrl={REPO_URL} stars={stars} />

      <main>
        {/* Hero */}
        <section className="relative overflow-hidden border-b border-zinc-800/80 bg-grid-subtle">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(245,158,11,0.12),transparent_60%)]"
          />
          <div className="relative mx-auto max-w-6xl px-4 py-20 sm:px-6 sm:py-28 lg:px-8">
            <div className="max-w-3xl">
              <div className="mb-6 inline-flex flex-wrap items-center gap-2 rounded-full border border-zinc-800 bg-zinc-900/80 px-3 py-1 text-xs text-zinc-300">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-400" aria-hidden="true" />
                <span className="font-mono text-amber-300">gauntlet-verify</span>
                <span className="text-zinc-600">·</span>
                <span>Open Source</span>
                <span className="text-zinc-600">·</span>
                <span>MIT License</span>
              </div>

              <h1 className="text-4xl font-bold tracking-tight text-white sm:text-6xl sm:leading-[1.08]">
                Adversarial verification for{" "}
                <span className="bg-gradient-to-r from-amber-200 via-amber-400 to-orange-400 bg-clip-text text-transparent">
                  AI coding agents
                </span>
                .
              </h1>

              <p className="mt-6 text-lg leading-relaxed text-zinc-400 sm:text-xl">
                An agent states what a change must do in a locked contract. Gauntlet attacks the
                diff — with adversarial inputs, an old-vs-new worktree oracle, and a mutation gate —
                and returns a compact JSON verdict it cannot game.
              </p>

              <div className="mt-8 max-w-xl">
                <CopyCommand command="npm install -D gauntlet-verify vitest typescript" />
              </div>

              <div className="mt-6 flex flex-wrap items-center gap-3">
                <a
                  href="#walkthrough"
                  className="inline-flex items-center gap-2 rounded-lg bg-amber-400 px-5 py-2.5 text-sm font-semibold text-zinc-950 transition-colors hover:bg-amber-300"
                >
                  <span>See how it works</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </a>
                <a
                  href={REPO_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/90 px-5 py-2.5 text-sm font-medium text-zinc-100 transition-colors hover:border-zinc-700 hover:bg-zinc-800"
                >
                  <Star className="h-4 w-4 text-amber-400" aria-hidden="true" />
                  <span>Star on GitHub</span>
                  {stars !== null && (
                    <span className="font-mono text-xs text-zinc-400">
                      ({stars.toLocaleString()})
                    </span>
                  )}
                </a>
                <a
                  href={SKILL_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-2.5 text-sm text-zinc-400 transition-colors hover:text-zinc-100"
                >
                  <Sparkles className="h-4 w-4 text-amber-400/80" aria-hidden="true" />
                  <span>Blind Contract Skill</span>
                </a>
              </div>
            </div>
          </div>
        </section>

        {/* Why Gauntlet */}
        <section id="why" className="border-b border-zinc-800/80 py-20 sm:py-24">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="max-w-2xl">
              <p className="font-mono text-xs font-semibold uppercase tracking-wider text-amber-400">
                The Problem
              </p>
              <h2 className="mt-2 text-2xl font-bold tracking-tight text-white sm:text-4xl">
                Traditional test runners weren&apos;t built for AI agents.
              </h2>
              <p className="mt-3 text-base text-zinc-400">
                Jest, Vitest, and pytest assume humans write tests once and maintain them for years.
                When coding agents run the loop instead, five predictable failures follow.
              </p>
            </div>

            <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {FAILURES.map((item) => (
                <div
                  key={item.num}
                  className="rounded-xl border border-zinc-800/90 bg-zinc-900/35 p-6 transition-colors hover:border-zinc-700"
                >
                  <span className="font-mono text-xs font-semibold text-amber-400/90">
                    FAILURE {item.num}
                  </span>
                  <h3 className="mt-2 text-base font-semibold text-zinc-100">{item.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-zinc-400">{item.body}</p>
                </div>
              ))}

              <div className="flex flex-col justify-between rounded-xl border border-amber-400/25 bg-amber-400/[0.04] p-6">
                <div>
                  <span className="font-mono text-xs font-semibold text-amber-300">
                    THE FIX
                  </span>
                  <h3 className="mt-2 text-base font-semibold text-white">
                    Separate spec from implementation
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-zinc-300">
                    Lock the contract hash before coding, verify against the base commit and
                    mutants, and hand the agent a token-budgeted JSON verdict it cannot talk its way
                    out of.
                  </p>
                </div>
                <a
                  href="#walkthrough"
                  className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-amber-300 hover:text-amber-200"
                >
                  <span>Walk through an example</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </a>
              </div>
            </div>
          </div>
        </section>

        {/* Interactive Walkthrough */}
        <section id="walkthrough" className="border-b border-zinc-800/80 py-20 sm:py-24">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="mb-10 max-w-2xl">
              <p className="font-mono text-xs font-semibold uppercase tracking-wider text-amber-400">
                Quickstart Walkthrough
              </p>
              <h2 className="mt-2 text-2xl font-bold tracking-tight text-white sm:text-4xl">
                Contract in. Un-gameable verdict out.
              </h2>
              <p className="mt-3 text-base text-zinc-400">
                Follow the three-step loop: declare invariants in TypeScript, lock the hash, and let
                Gauntlet try to break your agent&apos;s diff.
              </p>
            </div>

            <WalkthroughTabs />
          </div>
        </section>

        {/* 7 Core Principles */}
        <section id="principles" className="border-b border-zinc-800/80 py-20 sm:py-24">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="max-w-2xl">
              <p className="font-mono text-xs font-semibold uppercase tracking-wider text-amber-400">
                Architecture
              </p>
              <h2 className="mt-2 text-2xl font-bold tracking-tight text-white sm:text-4xl">
                Seven principles built for autonomous loops.
              </h2>
            </div>

            <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {PRINCIPLES.map((p) => {
                const Icon = p.icon
                return (
                  <div
                    key={p.title}
                    className="flex flex-col justify-between rounded-xl border border-zinc-800/90 bg-zinc-900/35 p-6"
                  >
                    <div>
                      <div className="flex items-center gap-3">
                        <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-950 text-amber-400">
                          <Icon className="h-4 w-4" aria-hidden="true" />
                        </span>
                        <h3 className="text-base font-semibold text-zinc-100">{p.title}</h3>
                      </div>
                      <p className="mt-3 text-sm leading-relaxed text-zinc-400">{p.practice}</p>
                    </div>
                    <p className="mt-4 border-t border-zinc-800/80 pt-3 font-mono text-[11px] text-zinc-400">
                      Fixes: <span className="text-zinc-200">{p.fixes}</span>
                    </p>
                  </div>
                )
              })}
            </div>
          </div>
        </section>

        {/* Verification Tiers */}
        <section id="tiers" className="border-b border-zinc-800/80 py-20 sm:py-24">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="max-w-2xl">
              <p className="font-mono text-xs font-semibold uppercase tracking-wider text-amber-400">
                Verification Tiers
              </p>
              <h2 className="mt-2 text-2xl font-bold tracking-tight text-white sm:text-4xl">
                Fast feedback on every edit. Deep proof before merge.
              </h2>
            </div>

            <div className="mt-12 grid gap-5 lg:grid-cols-3">
              {TIERS.map((tier) => {
                const Icon = tier.icon
                return (
                  <div
                    key={tier.name}
                    className="flex flex-col justify-between rounded-xl border border-zinc-800 bg-zinc-900/40 p-6"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-mono text-xs font-semibold ${tier.accent}`}
                        >
                          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>--tier {tier.name}</span>
                        </span>
                        <span className="inline-flex items-center gap-1 font-mono text-xs text-zinc-400">
                          <Timer className="h-3.5 w-3.5" aria-hidden="true" />
                          {tier.latency}
                        </span>
                      </div>

                      <p className="mt-4 text-sm font-medium text-zinc-200">{tier.summary}</p>

                      <ul className="mt-4 space-y-2.5 text-sm text-zinc-400">
                        {tier.bullets.map((b) => (
                          <li key={b} className="flex items-start gap-2">
                            <ShieldCheck
                              className="mt-0.5 h-4 w-4 shrink-0 text-amber-400/80"
                              aria-hidden="true"
                            />
                            <span>{b}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="mt-6">
                      <CopyCommand command={tier.command} compact />
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </section>

        {/* CLI, UI Contracts & CI */}
        <section id="cli" className="border-b border-zinc-800/80 py-20 sm:py-24">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="mb-10 max-w-2xl">
              <p className="font-mono text-xs font-semibold uppercase tracking-wider text-amber-400">
                CLI, UI &amp; GitHub CI
              </p>
              <h2 className="mt-2 text-2xl font-bold tracking-tight text-white sm:text-4xl">
                Drop into your repo, agent skill, or PR workflow.
              </h2>
              <p className="mt-3 text-base text-zinc-400">
                Works with Claude Code, Antigravity, Cursor, Codex, and GitHub Actions. Keep
                contracts locked outside the coding agent&apos;s reach.
              </p>
            </div>

            <CliTabs />
          </div>
        </section>

        {/* Open Source & Star CTA */}
        <section className="py-20 sm:py-24">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="relative overflow-hidden rounded-2xl border border-amber-400/25 bg-gradient-to-br from-zinc-900 via-zinc-950 to-zinc-950 p-8 sm:p-12">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-amber-400/10 blur-3xl"
              />

              <div className="relative flex flex-col justify-between gap-8 lg:flex-row lg:items-center">
                <div className="max-w-2xl">
                  <div className="inline-flex items-center gap-2 rounded-full border border-amber-400/30 bg-amber-400/10 px-3 py-1 font-mono text-xs text-amber-200">
                    <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" aria-hidden="true" />
                    <span>Open Source · MIT Licensed</span>
                  </div>
                  <h2 className="mt-4 text-2xl font-bold tracking-tight text-white sm:text-3xl">
                    Building with AI coding agents? Help others discover Gauntlet.
                  </h2>
                  <p className="mt-3 text-base text-zinc-400">
                    If Gauntlet catches bugs your agent&apos;s tests missed, starring the repository
                    on GitHub helps more developers find it — and PRs, contract examples, and issue
                    reports are always welcome.
                  </p>
                </div>

                <div className="flex flex-col gap-3 sm:flex-row lg:flex-col">
                  <a
                    href={REPO_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-amber-400 px-6 py-3 text-sm font-semibold text-zinc-950 transition-colors hover:bg-amber-300"
                  >
                    <Star className="h-4 w-4 fill-zinc-950" aria-hidden="true" />
                    <span>Star halloo-ai/gauntlet</span>
                    {stars !== null && (
                      <span className="rounded bg-zinc-950/15 px-1.5 py-0.5 font-mono text-xs">
                        {stars.toLocaleString()}
                      </span>
                    )}
                  </a>
                  <div className="flex items-center justify-center gap-2">
                    <a
                      href={ISSUES_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-xs font-medium text-zinc-200 transition-colors hover:border-zinc-700 hover:text-white"
                    >
                      <GitPullRequest className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Issues &amp; PRs</span>
                    </a>
                    <a
                      href={CONTRIBUTING_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-xs font-medium text-zinc-200 transition-colors hover:border-zinc-700 hover:text-white"
                    >
                      <GitFork className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Contribute</span>
                    </a>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-zinc-800/80 py-10">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 px-4 text-xs text-zinc-500 sm:flex-row sm:px-6 lg:px-8">
          <div className="flex items-center gap-2 font-mono">
            <span className="text-zinc-300">gauntlet-verify</span>
            <span>·</span>
            <span>Built for AI coding agents</span>
          </div>
          <div className="flex flex-wrap items-center gap-5">
            <a
              href={REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-zinc-200"
            >
              GitHub
            </a>
            <a
              href={ISSUES_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-zinc-200"
            >
              Issues
            </a>
            <a
              href={CONTRIBUTING_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-zinc-200"
            >
              Contributing
            </a>
            <a
              href={LICENSE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-zinc-200"
            >
              MIT License
            </a>
          </div>
        </div>
      </footer>
    </div>
  )
}
