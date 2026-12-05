import type * as fc from "fast-check"

export const GAUNTLET_CONTRACT_SYMBOL = Symbol.for("gauntlet.contract")
export const GAUNTLET_UI_CONTRACT_SYMBOL = Symbol.for("gauntlet.ui_contract")
export const GAUNTLET_BROWSER_CONTRACT_SYMBOL = Symbol.for("gauntlet.browser_contract")

export type Tier = "fast" | "deep" | "visual"
export type FailureClassification = "IMPL_BUG" | "TEST_BUG" | "CONTRACT_AMBIGUOUS"
export type VerdictStatus = "PASS" | "FAIL" | "GOALPOST_MOVED" | "CONTRACT_AMBIGUOUS"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyFn = (...args: any[]) => any

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ComponentTypeLike<Props = Record<string, any>> = (props: Props) => any

export interface InvariantRule<Fn extends AnyFn = AnyFn> {
  kind: "invariant"
  name: string
  check: (result: Awaited<ReturnType<Fn>>, args: Parameters<Fn>) => boolean | void | Promise<boolean | void>
}

export type ErrorMatcher = string | (new (...args: never[]) => Error)

export type ForbidRule =
  | { kind: "throws"; except: ErrorMatcher[] }
  | { kind: "mutatesInput" }
  | { kind: "returns"; predicate: (result: unknown) => boolean; label: string }
  | { kind: "exceedsMs"; maxMs: number }

export type DiffMatcher<Fn extends AnyFn = AnyFn> = (
  oldResult: Awaited<ReturnType<Fn>>,
  newResult: Awaited<ReturnType<Fn>>,
  args: Parameters<Fn>
) => boolean

export type ChangeRule<Fn extends AnyFn = AnyFn> =
  | { kind: "only"; fieldOrPath: string; when: string; matcher?: DiffMatcher<Fn> }
  | { kind: "allows"; description: string; matcher: DiffMatcher<Fn> }

export interface RouteProbeConfig {
  path: string
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE"
  screenOnly?: boolean
  authRequired?: boolean
  sampleParams?: Record<string, string>
}

export interface ContractSpec<Fn extends AnyFn = AnyFn> {
  name?: string
  intent: string
  invariants: InvariantRule<Fn>[]
  forbid?: ForbidRule[]
  changes?: ChangeRule<Fn>[]
  inputs?: fc.Arbitrary<unknown>[] | (() => fc.Arbitrary<unknown>[])
  examples?: Array<Parameters<Fn>>
  needsDb?: boolean
  concurrent?: boolean
  route?: RouteProbeConfig
  numRuns?: number
  seed?: number
}

export interface GauntletContract<Fn extends AnyFn = AnyFn> {
  readonly [GAUNTLET_CONTRACT_SYMBOL]: true
  readonly target: Fn
  readonly targetName: string
  readonly spec: ContractSpec<Fn>
}

// ---------------------------------------------------------------------------
// UI Contract Types (uiContract)
// ---------------------------------------------------------------------------

export interface A11yNode {
  role: string
  name: string
  disabled?: boolean
  href?: string
  ariaCurrent?: string
  ariaSort?: string
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface UiRenderContext<Props = Record<string, any>> {
  container: HTMLElement
  text: string
  a11yTree: A11yNode[]
  consoleErrors: string[]
  props: Props
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface UiInvariantRule<Props = Record<string, any>> {
  kind: "ui_invariant"
  name: string
  check: (ctx: UiRenderContext<Props>) => boolean | void | Promise<boolean | void>
}

export type UiForbidRule =
  | { kind: "throws"; except: ErrorMatcher[] }
  | { kind: "consoleError" }
  | { kind: "brokenText" }
  | { kind: "brandLeak"; terms: string[] }
  | { kind: "jargon"; terms?: string[] }
  | { kind: "emojis" }
  | { kind: "a11yViolations" }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface UiAction<Props = Record<string, any>> {
  name: string
  run: (ctx: UiRenderContext<Props>) => void | Promise<void>
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type UiDiffMatcher<Props = Record<string, any>> = (
  oldTree: A11yNode[],
  newTree: A11yNode[],
  props: Props
) => boolean

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type UiChangeRule<Props = Record<string, any>> =
  | { kind: "only"; fieldOrPath: string; when: string; matcher?: UiDiffMatcher<Props> }
  | { kind: "allows"; description: string; matcher: UiDiffMatcher<Props> }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface UiContractSpec<Props = Record<string, any>> {
  name?: string
  intent: string
  invariants: UiInvariantRule<Props>[]
  forbid?: UiForbidRule[]
  props?: fc.Arbitrary<Props> | (() => fc.Arbitrary<Props>)
  examples?: Props[]
  actions?: Array<UiAction<Props>>
  changes?: UiChangeRule<Props>[]
  a11yOracle?: boolean
  numRuns?: number
  seed?: number
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface GauntletUiContract<Props = Record<string, any>> {
  readonly [GAUNTLET_UI_CONTRACT_SYMBOL]: true
  readonly target: ComponentTypeLike<Props>
  readonly targetName: string
  readonly spec: UiContractSpec<Props>
}

// ---------------------------------------------------------------------------
// Browser Contract Types (browserContract / --tier visual)
// ---------------------------------------------------------------------------

export interface BrowserViewport {
  name: string
  width: number
  height: number
}

export type BrowserForbidRule =
  | { kind: "consoleError" }
  | { kind: "pageError" }
  | { kind: "failedRequests" }
  | { kind: "horizontalOverflow" }
  | { kind: "overlappingInteractive" }
  | { kind: "brokenImages" }
  | { kind: "brandLeak"; terms: string[] }
  | { kind: "jargon"; terms?: string[] }
  | { kind: "emojis" }
  | { kind: "brokenText" }

export interface BrowserCheckContext {
  url: string
  viewport: BrowserViewport
  colorScheme: "light" | "dark"
  text: string
  html: string
  screenshotPath?: string
  page: unknown
}

export interface BrowserInvariantRule {
  kind: "browser_invariant"
  name: string
  check: (ctx: BrowserCheckContext) => boolean | void | Promise<boolean | void>
}

export interface BrowserContractSpec {
  name: string
  intent: string
  path: string
  viewports?: BrowserViewport[]
  colorSchemes?: Array<"light" | "dark">
  forbid?: BrowserForbidRule[]
  invariants?: BrowserInvariantRule[]
  captureScreenshots?: boolean
  waitUntil?: "load" | "domcontentloaded" | "networkidle"
}

export interface GauntletBrowserContract {
  readonly [GAUNTLET_BROWSER_CONTRACT_SYMBOL]: true
  readonly targetName: string
  readonly spec: BrowserContractSpec
}

// ---------------------------------------------------------------------------
// Verdict & Lock Types
// ---------------------------------------------------------------------------

export interface VerdictFailure {
  id?: string
  contract?: string
  rule: string
  counterexample?: unknown
  got?: unknown
  old_got?: unknown
  at: string
  verdict: FailureClassification
  hint: string
}

export interface SurvivingMutant {
  at: string
  mutator: string
  diff: string
}

export interface GauntletVerdict {
  status: VerdictStatus
  tier: Tier
  contract_hash: string
  contracts_run: string[]
  failures: VerdictFailure[]
  dropped_test_bugs: number
  mutation_score: number | null
  mutator_engine?: "stryker" | "ast"
  surviving_mutants?: SurvivingMutant[]
  undeclared_diffs: number
  goalpost_moved: boolean
  contract_diff?: string
  uncovered_exports?: string[]
  screenshots?: string[]
  advisory?: boolean
  truncated_failures?: number
  ms: number
}

export interface LockRecord {
  contractPath: string
  hash: string
  lockedAt: string
  lockedFrom: string
  snapshot: string
}

export interface AntiCheatViolation {
  at: string
  rule: string
  detail: string
}

export interface SavedFailureRecord {
  id: string
  contractPath: string
  targetRelPath: string
  exportName: string
  rule: string
  args: unknown[]
  got: unknown
  oldGot?: unknown
  verdict: FailureClassification
  hint: string
  at: string
  createdAt: string
}
