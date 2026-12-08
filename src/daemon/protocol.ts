export type ZeroConfigFailureKind =
  | "TYPE_ERROR"
  | "TEST_FAIL"
  | "ANTI_CHEAT"
  | "SURVIVING_MUTANT"
  | "AGENT_SHORTCUT"
  | "ESCALATION_REQUIRED"
  | "SECURITY_FINDING"

export interface ZeroConfigFailure {
  id: string
  kind: ZeroConfigFailureKind
  at: string
  rule: string
  diff?: string
  confidence?: number
  hint: string
}

export interface JudgeGateSummary {
  backend: string
  ms: number
  risk_tier: "low" | "medium" | "high"
  weakened_tests_p: number
  stubbed_logic_p: number
  vetoed: boolean
  escalated: boolean
  escalation_reason?: string
}

export interface Loop2EscalationSummary {
  backend: string
  ms: number
  verdict: "PASS" | "FAIL" | "NEEDS_HUMAN_REVIEW"
  cleared: boolean
  findings_count: number
  reasoning_summary: string
}

export interface ZeroConfigVerdict {
  status: "PASS" | "FAIL" | "ESCALATE"
  loop: "inner" | "pre-pr"
  changed_files: string[]
  tests_run: string[]
  failures: ZeroConfigFailure[]
  mutation_score: number | null
  mutants_killed?: number
  mutants_total?: number
  judge?: JudgeGateSummary
  escalation?: Loop2EscalationSummary
  escalated: boolean
  truncated_failures?: number
  next_action: "NONE" | "FIX_CODE_AND_RERUN" | "RUN_PRE_PR_ESCALATION"
  ms: number
  warm: boolean
}

export interface ZeroConfigVerifyParams {
  repoRoot: string
  diffRef: string
  loop: "inner" | "pre-pr"
  budgetTokens: number
  runMutation: boolean
  mutationThreshold: number
  runJudge: boolean
  judgeBackend?: "sglang" | "mlx" | "openai-compat" | "jev" | "heuristic" | "auto"
  judgeUrl?: string
  judgeModel?: string
  runEscalation?: boolean
  escalateUrl?: string
  escalateModel?: string
  intent?: string
  includeFiles?: string[]
}

export type DaemonRequest =
  | { id: string; method: "ping" }
  | { id: string; method: "status" }
  | { id: string; method: "shutdown" }
  | { id: string; method: "verify"; params: ZeroConfigVerifyParams }

export type DaemonResponse =
  | { id: string; ok: true; result: unknown }
  | { id: string; ok: false; error: string }
