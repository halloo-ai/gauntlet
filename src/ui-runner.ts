import { createRequire } from "node:module"
import path from "node:path"
import { matchesAllowedError } from "./dsl.js"
import type {
  A11yNode,
  ComponentTypeLike,
  FailureClassification,
  GauntletUiContract,
  UiChangeRule,
  UiRenderContext,
} from "./types.js"
import { checkUiForbidden, extractA11yTree } from "./ui-a11y.js"
import { deepEqual, extractLocation, safeSerialize } from "./verdict.js"

interface ReactRuntimeLike {
  createElement: (type: ComponentTypeLike, props: Record<string, unknown>) => unknown
}

interface TestingLibraryLike {
  render: (ui: unknown) => { container: HTMLElement; unmount: () => void }
  cleanup: () => void
}

function loadRepoUiRuntime(repoRoot: string): {
  React: ReactRuntimeLike
  tl: TestingLibraryLike
} {
  const req = createRequire(path.join(repoRoot, "package.json"))
  const React = req("react") as ReactRuntimeLike
  const tl = req("@testing-library/react") as TestingLibraryLike
  return { React, tl }
}

function normalizeText(text: string): string {
  return text.replace(/\s+/g, " ").trim()
}

function stripA11yField(nodes: A11yNode[], field: string): A11yNode[] {
  return nodes.map((n) => {
    const copy = { ...n } as Record<string, unknown>
    delete copy[field]
    return copy as unknown as A11yNode
  })
}

function isDeclaredUiDiff<Props>(
  rules: UiChangeRule<Props>[] | undefined,
  oldTree: A11yNode[],
  newTree: A11yNode[],
  props: Props
): boolean {
  if (!rules || rules.length === 0) return false
  for (const rule of rules) {
    if (rule.kind === "allows") {
      if (rule.matcher(oldTree, newTree, props)) return true
      continue
    }
    if (rule.matcher) {
      if (rule.matcher(oldTree, newTree, props)) return true
      continue
    }
    if (deepEqual(stripA11yField(oldTree, rule.fieldOrPath), stripA11yField(newTree, rule.fieldOrPath))) {
      return true
    }
  }
  return false
}

export interface UiEvaluationOutcome {
  ok: boolean
  classification?: FailureClassification
  rule?: string
  got?: unknown
  oldGot?: unknown
  at?: string
  hint?: string
}

async function checkState<Props>(
  contract: GauntletUiContract<Props>,
  container: HTMLElement,
  props: Props,
  consoleErrors: string[],
  repoRoot: string,
  targetLocation: string,
  stepLabel?: string
): Promise<UiEvaluationOutcome> {
  const forbidRules = contract.spec.forbid ?? []
  const forbidCheck = checkUiForbidden(container, forbidRules, consoleErrors)
  if (!forbidCheck.ok) {
    return {
      ok: false,
      classification: "IMPL_BUG",
      rule: stepLabel ? `${forbidCheck.rule} (${stepLabel})` : forbidCheck.rule,
      got: safeSerialize(forbidCheck.detail),
      at: targetLocation,
      hint: forbidCheck.detail,
    }
  }

  const ctx: UiRenderContext<Props> = {
    container,
    text: normalizeText(container.textContent ?? ""),
    a11yTree: extractA11yTree(container),
    consoleErrors: [...consoleErrors],
    props,
  }

  for (const inv of contract.spec.invariants) {
    try {
      const passed = await inv.check(ctx)
      if (passed === false) {
        return {
          ok: false,
          classification: "IMPL_BUG",
          rule: stepLabel ? `invariant:${inv.name} (${stepLabel})` : `invariant:${inv.name}`,
          got: { text: ctx.text.slice(0, 160), a11yCount: ctx.a11yTree.length },
          at: targetLocation,
          hint: `UI invariant "${inv.name}" returned false${stepLabel ? ` after ${stepLabel}` : ""}`,
        }
      }
    } catch (err) {
      return {
        ok: false,
        classification: "IMPL_BUG",
        rule: stepLabel ? `invariant:${inv.name} (${stepLabel})` : `invariant:${inv.name}`,
        got: safeSerialize(err),
        at: extractLocation(err, repoRoot, targetLocation),
        hint: err instanceof Error ? err.message : String(err),
      }
    }
  }

  return { ok: true }
}

/**
 * Evaluates a `uiContract(Component, spec)` on a single `props` value, including:
 * - console.error capture
 * - forbidden DOM/brand/jargon/emoji/a11y checks
 * - invariants before and after any declared interaction `actions`
 * - optional semantic accessibility-tree oracle against `oldTarget` from base worktree
 */
export async function evaluateUiContract<Props>(
  contract: GauntletUiContract<Props>,
  props: Props,
  opts: {
    oldTarget?: ComponentTypeLike<Props> | null
    repoRoot: string
    targetLocation?: string
    runActions?: boolean
  }
): Promise<UiEvaluationOutcome> {
  const targetLocation = opts.targetLocation ?? `${contract.targetName}:1`
  const { React, tl } = loadRepoUiRuntime(opts.repoRoot)
  const forbidRules = contract.spec.forbid ?? []
  const throwRule = forbidRules.find((r): r is { kind: "throws"; except: never[] } => r.kind === "throws")

  const consoleErrors: string[] = []
  const origConsoleError = console.error
  console.error = (...args: unknown[]) => {
    const msg = args.map((a) => (a instanceof Error ? a.message : String(a))).join(" ")
    consoleErrors.push(msg)
  }

  let newTree: A11yNode[] = []
  try {
    let rendered: ReturnType<TestingLibraryLike["render"]>
    try {
      rendered = tl.render(
        React.createElement(contract.target as ComponentTypeLike, (props ?? {}) as Record<string, unknown>)
      )
    } catch (err) {
      if (throwRule && matchesAllowedError(err, throwRule.except)) {
        return { ok: true }
      }
      return {
        ok: false,
        classification: "IMPL_BUG",
        rule: "forbid.throws",
        got: safeSerialize(err),
        at: extractLocation(err, opts.repoRoot, targetLocation),
        hint: err instanceof Error ? `Component threw during render: ${err.message}` : "Component threw during render",
      }
    }

    const initialCheck = await checkState(
      contract,
      rendered.container,
      props,
      consoleErrors,
      opts.repoRoot,
      targetLocation
    )
    if (!initialCheck.ok) return initialCheck

    newTree = extractA11yTree(rendered.container)

    if (opts.runActions !== false && contract.spec.actions && contract.spec.actions.length > 0) {
      for (const action of contract.spec.actions) {
        const ctx: UiRenderContext<Props> = {
          container: rendered.container,
          text: normalizeText(rendered.container.textContent ?? ""),
          a11yTree: extractA11yTree(rendered.container),
          consoleErrors: [...consoleErrors],
          props,
        }
        try {
          await action.run(ctx)
        } catch (err) {
          return {
            ok: false,
            classification: "IMPL_BUG",
            rule: `action:${action.name}`,
            got: safeSerialize(err),
            at: extractLocation(err, opts.repoRoot, targetLocation),
            hint: err instanceof Error ? `Action "${action.name}" threw: ${err.message}` : `Action "${action.name}" failed`,
          }
        }
        const postCheck = await checkState(
          contract,
          rendered.container,
          props,
          consoleErrors,
          opts.repoRoot,
          targetLocation,
          `after ${action.name}`
        )
        if (!postCheck.ok) return postCheck
      }
    }
  } finally {
    tl.cleanup()
    console.error = origConsoleError
  }

  // Optional semantic accessibility-tree oracle against old component
  if (opts.oldTarget && contract.spec.a11yOracle !== false) {
    let oldTree: A11yNode[] | null = null
    const origErr = console.error
    console.error = () => {}
    try {
      const oldRendered = tl.render(
        React.createElement(opts.oldTarget as ComponentTypeLike, (props ?? {}) as Record<string, unknown>)
      )
      oldTree = extractA11yTree(oldRendered.container)
    } catch {
      oldTree = null
    } finally {
      tl.cleanup()
      console.error = origErr
    }

    if (oldTree && !deepEqual(oldTree, newTree) && !isDeclaredUiDiff(contract.spec.changes, oldTree, newTree, props)) {
      return {
        ok: false,
        classification: "CONTRACT_AMBIGUOUS",
        rule: "oracle.undeclared_ui_diff",
        oldGot: safeSerialize(oldTree),
        got: safeSerialize(newTree),
        at: targetLocation,
        hint: "Semantic accessibility tree changed relative to HEAD without a matching changes.only/allows rule.",
      }
    }
  }

  return { ok: true }
}
