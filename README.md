# Gauntlet

**An adversarial verification framework built for AI coding agents, not humans.**

[![Website](https://img.shields.io/badge/Website-gauntlet--verify.vercel.app-f59e0b?style=flat-square)](https://gauntlet-verify.vercel.app)
[![License: MIT](https://img.shields.io/badge/License-MIT-zinc?style=flat-square)](./LICENSE)

An agent states what a change must do in a locked contract, Gauntlet attacks the change, and the agent gets back a small, machine-readable JSON verdict it cannot game.

👉 **Website & interactive walkthrough:** [gauntlet-verify.vercel.app](https://gauntlet-verify.vercel.app)

---

## Why Gauntlet?

Jest, Vitest, and pytest were designed for humans who write tests once and maintain them for years. When AI coding agents use them, five failures follow:

1. **The agent grades its own homework.** The same model writes the code and the test, encoding the same misunderstanding into both.
2. **Happy-path tests that mirror the implementation.** Agents write `expect(add(2, 2)).toBe(4)` because it is cheap. Nothing checks whether the test would fail if the code were broken.
3. **Moving the goalposts.** When a test fails, the easiest fix for an agent is to weaken the assertion. Traditional test runners cannot tell a real fix from a watered-down test.
4. **Output built for eyes, not context windows.** A 400-line ANSI stack trace burns tokens and buries the one fact the agent needs: which input broke which rule.
5. **Test debt.** Agents generate hundreds of brittle tests pinning today's implementation. Every refactor breaks them, and the next agent "fixes" them by deleting assertions.

---

## Gauntlet v2: Zero-Config Mode, Warm Daemon & Calibrated Judge

Gauntlet v2 works on **any TypeScript / Next.js repo with zero `.contract.ts` files required**:

1. **Zero-Config Hook & MCP Setup:**
   ```bash
   npx gauntlet init
   ```
   Installs a Claude Code `Stop` hook (`.claude/settings.json`) and project MCP server (`.mcp.json` exposing `verify_diff`, `verify_pre_pr`, `lock_contract`, `daemon_status`).
2. **Warm Cross-OS Verification Daemon (`src/daemon/`):**
   Keeps `IncrementalTsService`, `WarmVitestPool`, and `WarmMutatorPool` (in-memory safe inline-ternary mutant switcher with loop-iteration guards) hot across agent turns via a Unix socket (`.gauntlet/daemon.sock` on macOS/Linux) or named pipe (`\\.\pipe\gauntlet-<hash>` on Windows).
3. **Veto-Only System-One Judge + Loop 2 CoT AppSec Escalation (`src/judge/`):**
   - **System-One (`noul` / `choice` / `score`):** Single-forward-pass calibrated logprobs only **veto** agent shortcuts (weakened tests, swallowed catches, stubs) or **escalate** high-risk diffs—deterministic execution stays ground truth.
   - **Local GPU / MLX / Offline:** Run on Windows CUDA (`scripts/start-gpu-judge.ps1` with `llama-server` + `Qwen2.5-Coder-7B-Instruct-Q4_K_M`, ~5.85 GB VRAM on RTX 3060 Ti, `p50 = 219ms`), Docker SGLang, Apple Silicon MLX (`python/gauntlet_mlx_judge.py`), or zero-dependency `HeuristicJudgeBackend`.
   - **Loop 2 CoT (`--loop pre-pr` / `--escalate`):** Audits `idor_rbac`, `multi_tenant_isolation`, `nextjs_ssr_edge_leak`, and `payments_billing` sinks (`src/judge/escalate.ts`).
   - **Calibrated on 57 real & curated TS diffs** (leak-free 30/27 split, `T = 0.36`, `vetoThreshold = 0.80`, `escalateLow = 0.25`): `0/11` holdout false vetoes, `0/11` end-to-end false positives, `16/16` System-One catch rate ([CALIBRATION_REPORT.md](./benchmarks/CALIBRATION_REPORT.md)).

```bash
# Inner loop (Claude Code Stop hook)
npx gauntlet verify --zero-config --diff HEAD --budget 1200tok

# Pre-PR loop with Loop 2 AppSec CoT escalation
npx gauntlet verify --zero-config --loop pre-pr --diff origin/main --budget 1800tok
```

---

## Core Principles

| Principle | What it means in practice | Failure it fixes |
|---|---|---|
| **Contract before code** | A short contract (invariants, forbidden behavior, declared diffs vs base commit) is hashed and locked before the run | Grading own homework, moving goalposts |
| **Diff-scoped** | Reads `git diff`, maps hunks via the TypeScript compiler API to changed exports and direct callers, and runs only that surface | Slow full-suite runs, irrelevant noise |
| **Tests proven to bite** | Every check is tested against line-scoped mutants of the changed code; weak contracts fail the mutation gate | Happy-path tests that mirror the code |
| **Old code is the oracle** | Checks out the base commit in a detached `git worktree`, runs the same inputs against old & new side by side, and flags undeclared diffs | Silent regressions |
| **Adversarial inputs** | Synthesizes property generators from TypeScript types & Zod schemas, blended with `-0`, `NaN`, `__proto__`, circular refs, DST dates, and huge/empty values | Missing edge cases |
| **Ephemeral by default** | Runs live in `.gauntlet/run-<id>/` and are deleted after exit; only shrunk failing counterexamples are promoted to permanent tests | Test debt |
| **Verdicts for context windows** | Compact JSON capped by `--budget <N>tok`: broken rule, shrunk counterexample, `file:line`, and fixed classification | Wasted context, buried signal |

---

## Quickstart

### 1. Install

```bash
npm install -D gauntlet-verify vitest typescript
```

### 2. Write a contract (`contracts/applyDiscount.contract.ts`)

```ts
import { contract, invariant, forbid, changes, fc } from "gauntlet-verify"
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
})
```

### 3. Lock the contract & run Gauntlet

```bash
# Lock the contract hash (or pull from a GitHub issue with `gauntlet lock --issue 42`)
npx gauntlet lock contracts/applyDiscount.contract.ts

# Run diff-scoped fast verification
npx gauntlet verify --diff HEAD --tier fast --budget 2000tok
```

### 4. Read the JSON verdict

```json
{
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
      "hint": "Invariant \"never above original\" returned false"
    }
  ],
  "dropped_test_bugs": 0,
  "mutation_score": null,
  "undeclared_diffs": 0,
  "goalpost_moved": false,
  "ms": 1412
}
```

### Three Classifications, Three Fixed Moves

| Verdict | Meaning | Agent's next move |
|---|---|---|
| `IMPL_BUG` | New code breaks a locked `invariant`, `forbid`, or mutation gate | Fix the code and rerun |
| `TEST_BUG` | Auto-generated invalid input threw identically on the base commit | Dropped automatically by Gauntlet; no action |
| `CONTRACT_AMBIGUOUS` | Old and new code differ where invariants pass and no `changes()` rule permits it | **Stop and ask the human** |
| `GOALPOST_MOVED` | Contract file was edited after its `.gauntlet/locks/` hash was locked | **Stop — human reviews `contract_diff`** |

---

## Verification Tiers

| Tier | Command | What it runs | Typical latency |
|---|---|---|---|
| `fast` | `gauntlet verify --diff HEAD --tier fast` | Static anti-cheat AST guard, lock check, diff scoping, adversarial property search, worktree old-vs-new oracle, headless `uiContract` fuzzing & semantic a11y checks | **1–3s** |
| `deep` | `gauntlet verify --diff HEAD --tier deep` | Everything in `fast` + line-scoped Stryker mutation gate (with AST micro-mutator fallback), `fc.scheduler()` async interleaving search (`concurrent: true`), and in-Node HTTP route adversarial probes | **15–45s** |
| `visual` | `gauntlet verify --tier visual --url http://localhost:3000 --screenshots` | Real headless Chromium (`playwright-core`) checks across desktop/mobile & light/dark for horizontal overflow, overlapping fixed overlays, broken images, console/page errors, and copy rules | **5–20s** |

---

## UI & Browser Contracts

Gauntlet also supports `uiContract()` (headless `happy-dom` prop fuzzing + interactive actions + semantic `computeAccessibleName` / empty-button / broken-text / emoji checks) and `browserContract()` (real Chromium layout geometry & screenshot capture):

```ts
import { uiContract, uiInvariant, forbid, fc } from "gauntlet-verify"
import { StatusCard } from "../src/components/StatusCard"

export default uiContract(StatusCard, {
  intent: "Render heading and count; toggle details without a11y violations",
  props: fc.record({ title: fc.string({ minLength: 1 }), count: fc.nat(1000) }),
  invariants: [
    uiInvariant("shows count", (ctx) => ctx.text.includes(String(ctx.props.count))),
  ],
  forbid: [forbid.throws(), forbid.consoleError(), forbid.brokenText(), forbid.a11yViolations()],
})
```

---

## CLI Reference

```bash
# Verify diff-scoped contracts (or pass --contract path/to/file.contract.ts)
npx gauntlet verify --diff HEAD --tier fast --budget 2000tok
npx gauntlet verify --diff HEAD --tier deep --mutation-threshold 0.8 --budget 2000tok
npx gauntlet verify --tier visual --url http://localhost:3000 --screenshots

# Lock a contract file or extract + lock directly from a GitHub Issue
npx gauntlet lock contracts/applyDiscount.contract.ts
npx gauntlet lock --issue 42

# Promote a shrunk failing counterexample into a standalone Vitest regression test
npx gauntlet promote f-01 --out tests/gauntlet/apply-discount-f-01.test.ts

# Inspect diff-scoped changed exports, direct callers, and matched contracts
npx gauntlet scope --diff HEAD
```

### Optional `gauntlet.config.json`

Place a `gauntlet.config.json` at your repo root to customize paths or safety rules:

```json
{
  "contractsDir": "contracts",
  "locksDir": ".gauntlet/locks",
  "blockedHosts": ["api.production-provider.com"],
  "secretEnvKeys": ["DATABASE_URL", "JWT_SECRET"],
  "dbSetupFiles": ["tests/setup.ts"],
  "dbGlobalSetup": ["tests/global-setup.ts"]
}
```

---

## Blind Contract Authoring & GitHub CI

- **Blind contract skill:** Include [`skills/gauntlet-contract/SKILL.md`](./skills/gauntlet-contract/SKILL.md) in your agent setup (Claude Code, Antigravity, Cursor, Codex). A separate blind agent drafts contracts strictly from the GitHub issue + exported TypeScript signatures without reading implementation code, and a human locks the hash before the fix begins.
- **GitHub Issue Template:** [`.github/ISSUE_TEMPLATE/bug-with-contract.yml`](./.github/ISSUE_TEMPLATE/bug-with-contract.yml) lets issues carry an embedded `ts gauntlet-contract` block locked with `npx gauntlet lock --issue <N>`.
- **PR CI Gate:** Run `npx gauntlet verify --ci --diff origin/${{ github.base_ref }} --tier fast --budget 2000tok` with `fetch-depth: 0` in GitHub Actions to enforce locked contracts outside the agent's control.

---

## Try the Included Example

```bash
npm install
npm run build
node dist/cli.js verify --contract examples/pricing/applyDiscount.contract.ts --tier fast --budget 2000tok --no-oracle
```

## License

[MIT](./LICENSE)
