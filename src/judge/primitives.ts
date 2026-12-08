export interface NoulQuestion {
  readonly kind: "noul"
  readonly prompt: string
}

export interface ChoiceQuestion<T extends Record<string, string> = Record<string, string>> {
  readonly kind: "choice"
  readonly prompt: string
  readonly options: T
}

export interface ScoreQuestion<L extends readonly string[] = readonly string[]> {
  readonly kind: "score"
  readonly prompt: string
  readonly rubric: L
}

export type QuestionDef = NoulQuestion | ChoiceQuestion | ScoreQuestion

export function noul(prompt: string): NoulQuestion {
  return { kind: "noul", prompt }
}

export function choice<T extends Record<string, string>>(
  prompt: string,
  options: T
): ChoiceQuestion<T> {
  return { kind: "choice", prompt, options }
}

export function score<const L extends readonly string[]>(
  prompt: string,
  rubric: L
): ScoreQuestion<L> {
  return { kind: "score", prompt, rubric }
}

export interface NoulAnswer {
  value: boolean
  probability: number
  rawProbability: number
  rawLogprobs?: number[]
}

export interface ChoiceAnswer<K extends string> {
  value: K
  probability: number
  probabilities: Record<K, number>
  rawLogprobs?: number[]
}

export interface ScoreAnswer<L extends readonly string[]> {
  value: number
  label: L[number]
  probability: number
  probabilities: number[]
  rawLogprobs?: number[]
}

export type InferAnswer<Q extends QuestionDef> = Q extends NoulQuestion
  ? NoulAnswer
  : Q extends ChoiceQuestion<infer T>
    ? ChoiceAnswer<Extract<keyof T, string>>
    : Q extends ScoreQuestion<infer L>
      ? ScoreAnswer<L>
      : never

export type InferAnswers<Q extends Record<string, QuestionDef>> = {
  [K in keyof Q]: InferAnswer<Q[K]>
}

export interface DecisionEvaluateResult<Q extends Record<string, QuestionDef>> {
  answers: InferAnswers<Q>
  backend: string
  model: string
  ms: number
}
