export {
  contract,
  uiContract,
  browserContract,
  invariant,
  uiInvariant,
  forbid,
  changes,
  isGauntletContract,
  isGauntletUiContract,
  isGauntletBrowserContract,
} from "./dsl.js"
export { adversarial, fromZod } from "./adversarial.js"
export * as fc from "fast-check"

// Gauntlet v2: Zero-Config Daemon, Ternary Mutator, System-One Judge, Hooks & MCP
export { noul, choice, score } from "./judge/primitives.js"
export type {
  NoulQuestion,
  ChoiceQuestion,
  ScoreQuestion,
  QuestionDef,
  InferAnswer,
  InferAnswers,
  DecisionEvaluateResult,
} from "./judge/primitives.js"
export {
  logSumExp,
  softmaxFromLogprobs,
  applyTemperatureScaling,
  fitTemperature,
  computeEce,
  computeBrier,
  classifyVetoProbability,
  DEFAULT_VETO_POLICY,
} from "./judge/calibration.js"
export {
  OpenAILogprobsBackend,
  MlxSidecarBackend,
  HeuristicJudgeBackend,
  type DecisionBackend,
} from "./judge/backends.js"
export {
  createJudgeBackend,
  DIFF_JUDGE_QUESTIONS,
  runDiffJudgeGates,
  touchesTestFile,
  type JudgeEngineConfig,
} from "./judge/engine.js"
export {
  analyzeAppSecSignals,
  runLoop2Escalation,
  type AppSecCategory,
  type AppSecFinding,
  type Loop2EscalationConfig,
  type Loop2EscalationInput,
  type Loop2EscalationOutcome,
} from "./judge/escalate.js"
export {
  instrumentTernaryMutants,
  type TernaryMutantDescriptor,
  type TernaryInstrumentResult,
} from "./mutator/ternary-transform.js"
export {
  runTernaryMutationGate,
  WarmMutatorPool,
  type TernaryMutationRunResult,
  type TernaryMutationGateOpts,
} from "./mutator/runner.js"
export { IncrementalTsService } from "./daemon/ts-service.js"
export { WarmVitestPool, findAffectedTestFiles } from "./daemon/vitest-pool.js"
export { startGauntletDaemon } from "./daemon/server.js"
export { runZeroConfigViaDaemon, ensureDaemonRunning, getDaemonStatus, stopDaemon } from "./daemon/client.js"
export { runZeroConfigVerify, formatZeroConfigVerdict } from "./zero-config.js"
export { installAgentHooks } from "./hooks.js"
export { handleMcpRequest, startMcpStdioServer } from "./mcp.js"
export type {
  ZeroConfigFailure,
  ZeroConfigFailureKind,
  ZeroConfigVerdict,
  ZeroConfigVerifyParams,
  JudgeGateSummary,
  Loop2EscalationSummary,
} from "./daemon/protocol.js"
export type {
  A11yNode,
  AnyFn,
  AntiCheatViolation,
  BrowserCheckContext,
  BrowserContractSpec,
  BrowserForbidRule,
  BrowserInvariantRule,
  BrowserViewport,
  ChangeRule,
  ComponentTypeLike,
  ContractSpec,
  DiffMatcher,
  ErrorMatcher,
  FailureClassification,
  ForbidRule,
  GauntletBrowserContract,
  GauntletContract,
  GauntletUiContract,
  GauntletVerdict,
  InvariantRule,
  LockRecord,
  RouteProbeConfig,
  SavedFailureRecord,
  SurvivingMutant,
  Tier,
  UiAction,
  UiChangeRule,
  UiContractSpec,
  UiDiffMatcher,
  UiForbidRule,
  UiInvariantRule,
  UiRenderContext,
  VerdictFailure,
  VerdictStatus,
} from "./types.js"
