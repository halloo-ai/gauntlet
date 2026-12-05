---
name: gauntlet-contract
description: Blind contract authoring skill for Gauntlet. Drafts a locked verification contract strictly from a GitHub issue description and exported TypeScript signatures without reading implementation bodies or diffs.
---

# Gauntlet Blind Contract Author

Use this skill when drafting a verification contract (`contracts/<slug>.contract.ts`) for an issue or bug fix **before** or **independently of** reading the implementation.

## Strict Blindness Rules

1. **Allowed inputs ONLY:**
   - The issue title, problem statement, and acceptance criteria.
   - **Exported TypeScript signatures and type definitions** of the target function(s) or component(s) (never read function bodies, helper implementations, PR diffs, or existing unit tests).
2. **Never read implementation code** before writing the contract. Doing so recreates the "same misunderstanding on both sides" failure.
3. **Never weaken an existing locked contract.** If behavior intentionally changes, declare it with `changes.only(...)` or `changes.allows(...)` and let a human review and re-lock.

## Authoring Procedure

1. Read the issue text (`gh issue view <N>`) and inspect only the exported TypeScript types/signatures of the target module.
2. Create `contracts/issue-<N>.contract.ts` importing from `"gauntlet-verify"`:
   - State a crisp one-line `intent`.
   - Write `invariants` encoding what **must always hold**.
   - Add `forbid.throws({ except: [...] })` and `forbid.mutatesInput()`.
   - Declare any expected behavioral difference via `changes.only(...)` or `changes.allows(...)` so the old-vs-new oracle distinguishes intended fixes from regressions.
   - Supply `inputs: () => [...]` using `adversarial.*`, `fromZod(...)`, and `fc.*` when types have domain constraints, plus `examples` for the exact bug reproducer.
3. **Stop and hand to human for review & lock:**
   ```bash
   npx gauntlet lock contracts/issue-<N>.contract.ts
   ```
   (or paste into the GitHub issue's `Gauntlet Contract` block and run `npx gauntlet lock --issue <N>`).
4. During implementation, run:
   ```bash
   npx gauntlet verify --diff HEAD --tier fast --budget 2000tok
   ```
   - `IMPL_BUG` -> fix code, rerun.
   - `TEST_BUG` -> dropped automatically by Gauntlet.
   - `CONTRACT_AMBIGUOUS` or `GOALPOST_MOVED` -> **stop and ask the human**.
   - Before PR merge, run `--tier deep` and promote any shrunk failure with `npx gauntlet promote <failure-id>`.
