import {
  GAUNTLET_BROWSER_CONTRACT_SYMBOL,
  GAUNTLET_CONTRACT_SYMBOL,
  GAUNTLET_UI_CONTRACT_SYMBOL,
  type AnyFn,
  type BrowserContractSpec,
  type ChangeRule,
  type ComponentTypeLike,
  type ContractSpec,
  type DiffMatcher,
  type ErrorMatcher,
  type ForbidRule,
  type GauntletBrowserContract,
  type GauntletContract,
  type GauntletUiContract,
  type InvariantRule,
  type UiContractSpec,
  type UiInvariantRule,
} from "./types.js"
import { deepEqual } from "./verdict.js"

export function contract<Fn extends AnyFn>(
  target: Fn,
  spec: ContractSpec<Fn>
): GauntletContract<Fn> {
  if (typeof target !== "function") {
    throw new Error("gauntlet contract() requires a function as its first argument")
  }
  if (!spec || typeof spec.intent !== "string" || !Array.isArray(spec.invariants)) {
    throw new Error("gauntlet contract() requires { intent, invariants }")
  }
  return {
    [GAUNTLET_CONTRACT_SYMBOL]: true,
    target,
    targetName: spec.name || target.name || "anonymous",
    spec,
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function uiContract<Props = Record<string, any>>(
  target: ComponentTypeLike<Props>,
  spec: UiContractSpec<Props>
): GauntletUiContract<Props> {
  if (typeof target !== "function") {
    throw new Error("gauntlet uiContract() requires a React component function as its first argument")
  }
  if (!spec || typeof spec.intent !== "string" || !Array.isArray(spec.invariants)) {
    throw new Error("gauntlet uiContract() requires { intent, invariants }")
  }
  return {
    [GAUNTLET_UI_CONTRACT_SYMBOL]: true,
    target,
    targetName: spec.name || target.name || "Component",
    spec,
  }
}

export function browserContract(spec: BrowserContractSpec): GauntletBrowserContract {
  if (!spec || typeof spec.name !== "string" || typeof spec.intent !== "string" || typeof spec.path !== "string") {
    throw new Error("gauntlet browserContract() requires { name, intent, path }")
  }
  return {
    [GAUNTLET_BROWSER_CONTRACT_SYMBOL]: true,
    targetName: spec.name,
    spec,
  }
}

export function invariant<Fn extends AnyFn = AnyFn>(
  name: string,
  check: InvariantRule<Fn>["check"]
): InvariantRule<Fn> {
  return { kind: "invariant", name, check }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function uiInvariant<Props = Record<string, any>>(
  name: string,
  check: UiInvariantRule<Props>["check"]
): UiInvariantRule<Props> {
  return { kind: "ui_invariant", name, check }
}

export const forbid = {
  throws(opts?: { except?: ErrorMatcher[] }): { kind: "throws"; except: ErrorMatcher[] } {
    return { kind: "throws", except: opts?.except ?? [] }
  },
  mutatesInput(): ForbidRule {
    return { kind: "mutatesInput" }
  },
  returns(predicate: (result: unknown) => boolean, label: string): ForbidRule {
    return { kind: "returns", predicate, label }
  },
  exceedsMs(maxMs: number): ForbidRule {
    return { kind: "exceedsMs", maxMs }
  },
  consoleError(): { kind: "consoleError" } {
    return { kind: "consoleError" }
  },
  pageError(): { kind: "pageError" } {
    return { kind: "pageError" }
  },
  failedRequests(): { kind: "failedRequests" } {
    return { kind: "failedRequests" }
  },
  brokenText(): { kind: "brokenText" } {
    return { kind: "brokenText" }
  },
  brandLeak(opts?: { terms?: string[] }): { kind: "brandLeak"; terms: string[] } {
    return { kind: "brandLeak", terms: opts?.terms ?? [] }
  },
  jargon(opts?: { terms?: string[] }): { kind: "jargon"; terms?: string[] } {
    return { kind: "jargon", terms: opts?.terms }
  },
  emojis(): { kind: "emojis" } {
    return { kind: "emojis" }
  },
  a11yViolations(): { kind: "a11yViolations" } {
    return { kind: "a11yViolations" }
  },
  horizontalOverflow(): { kind: "horizontalOverflow" } {
    return { kind: "horizontalOverflow" }
  },
  overlappingInteractive(): { kind: "overlappingInteractive" } {
    return { kind: "overlappingInteractive" }
  },
  brokenImages(): { kind: "brokenImages" } {
    return { kind: "brokenImages" }
  },
}

export const changes = {
  only<Fn extends AnyFn = AnyFn>(
    fieldOrPath: string,
    when: string,
    matcher?: DiffMatcher<Fn>
  ): ChangeRule<Fn> {
    return { kind: "only", fieldOrPath, when, matcher }
  },
  allows<Fn extends AnyFn = AnyFn>(
    description: string,
    matcher: DiffMatcher<Fn>
  ): ChangeRule<Fn> {
    return { kind: "allows", description, matcher }
  },
}

export function isGauntletContract(value: unknown): value is GauntletContract {
  return Boolean(
    value &&
      typeof value === "object" &&
      GAUNTLET_CONTRACT_SYMBOL in value &&
      (value as GauntletContract)[GAUNTLET_CONTRACT_SYMBOL] === true
  )
}

export function isGauntletUiContract(value: unknown): value is GauntletUiContract {
  return Boolean(
    value &&
      typeof value === "object" &&
      GAUNTLET_UI_CONTRACT_SYMBOL in value &&
      (value as GauntletUiContract)[GAUNTLET_UI_CONTRACT_SYMBOL] === true
  )
}

export function isGauntletBrowserContract(value: unknown): value is GauntletBrowserContract {
  return Boolean(
    value &&
      typeof value === "object" &&
      GAUNTLET_BROWSER_CONTRACT_SYMBOL in value &&
      (value as GauntletBrowserContract)[GAUNTLET_BROWSER_CONTRACT_SYMBOL] === true
  )
}

function collectFromModule<T>(
  mod: Record<string, unknown>,
  guard: (val: unknown) => val is T
): T[] {
  const found: T[] = []
  const seen = new Set<T>()

  const push = (val: unknown) => {
    if (guard(val) && !seen.has(val)) {
      seen.add(val)
      found.push(val)
    } else if (Array.isArray(val)) {
      for (const item of val) push(item)
    }
  }

  push(mod.default)
  for (const [key, val] of Object.entries(mod)) {
    if (key === "default") continue
    push(val)
  }
  return found
}

export function extractContractsFromModule(mod: Record<string, unknown>): GauntletContract[] {
  return collectFromModule(mod, isGauntletContract)
}

export function extractUiContractsFromModule(mod: Record<string, unknown>): GauntletUiContract[] {
  return collectFromModule(mod, isGauntletUiContract)
}

export function extractBrowserContractsFromModule(mod: Record<string, unknown>): GauntletBrowserContract[] {
  return collectFromModule(mod, isGauntletBrowserContract)
}

export function matchesAllowedError(error: unknown, except: ErrorMatcher[]): boolean {
  if (!(error instanceof Error)) return false
  for (const matcher of except) {
    if (typeof matcher === "string") {
      if (error.name === matcher || error.constructor?.name === matcher) return true
    } else if (error instanceof matcher) {
      return true
    }
  }
  return false
}

function stripPath(value: unknown, segments: string[]): unknown {
  if (segments.length === 0 || !value || typeof value !== "object" || Array.isArray(value)) {
    return value
  }
  const [head, ...rest] = segments
  const copy: Record<string, unknown> = {}
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (key === head) {
      if (rest.length > 0) {
        copy[key] = stripPath((value as Record<string, unknown>)[key], rest)
      }
    } else {
      copy[key] = (value as Record<string, unknown>)[key]
    }
  }
  return copy
}

export function isDeclaredDiff<Fn extends AnyFn>(
  rules: ChangeRule<Fn>[] | undefined,
  oldResult: Awaited<ReturnType<Fn>>,
  newResult: Awaited<ReturnType<Fn>>,
  args: Parameters<Fn>
): boolean {
  if (!rules || rules.length === 0) return false
  for (const rule of rules) {
    if (rule.kind === "allows") {
      if (rule.matcher(oldResult, newResult, args)) return true
      continue
    }
    if (rule.matcher) {
      if (rule.matcher(oldResult, newResult, args)) return true
      continue
    }
    const segments = rule.fieldOrPath.split(".").filter(Boolean)
    if (segments.length > 0 && oldResult && newResult && typeof oldResult === "object" && typeof newResult === "object") {
      const oldWithout = stripPath(oldResult, segments)
      const newWithout = stripPath(newResult, segments)
      if (deepEqual(oldWithout, newWithout)) return true
    }
  }
  return false
}
