import { generateText, isStepCount, type LanguageModel, type ModelMessage, type ToolSet } from 'ai'

/** Tokens a whole scan may spend. Shared by every worker of the scan and added to as they run. */
/** `used` counts cached input at CACHED_INPUT_WEIGHT; `detail` holds the raw counts. */
export interface Budget { limit: number; used: number; detail?: TokenDetail }

/** Where a scan's tokens went. The three phases add up to the total, and so do input and output; cached input is part of input, reasoning part of output. */
export interface TokenDetail { profile: number; assess: number; verify: number; input: number; cachedInput: number; output: number; reasoning: number }
export type TokenPhase = 'profile' | 'assess' | 'verify'

interface Usage { inputTokens?: number; outputTokens?: number; inputTokenDetails?: { cacheReadTokens?: number }; outputTokenDetails?: { reasoningTokens?: number } }

/**
 * What a token of cached input counts toward the budget. Most of a scan is the same conversation sent again
 * on every step; providers bill that repeat at a fraction of the price, so the limit counts it at a fraction too.
 */
export const CACHED_INPUT_WEIGHT = 0.25

/** Adds one model call to the budget, weighted by cost, and its raw counts to the breakdown. Returns what it added to the budget. */
export function spend(budget: Budget, usage: Usage, phase: TokenPhase): number {
  const input = usage.inputTokens ?? 0
  const output = usage.outputTokens ?? 0
  const d = (budget.detail ??= { profile: 0, assess: 0, verify: 0, input: 0, cachedInput: 0, output: 0, reasoning: 0 })
  d[phase] += input + output
  d.input += input
  d.cachedInput += usage.inputTokenDetails?.cacheReadTokens ?? 0
  d.output += output
  d.reasoning += usage.outputTokenDetails?.reasoningTokens ?? 0
  const cached = Math.min(input, usage.inputTokenDetails?.cacheReadTokens ?? 0)
  const weighted = Math.round(input - cached + cached * CACHED_INPUT_WEIGHT + output)
  budget.used += weighted
  return weighted
}

export interface AgentEvent { kind: 'tool_call' | 'tool_result' | 'text' | 'retry' | 'error'; name?: string; summary: string }

export interface AgentResult {
  stopReason: 'done' | 'budget' | 'max_steps' | 'aborted' | 'error'
  /** Tokens this run spent, input and output together. */
  tokens: number
  /** Why the run failed, safe to store and show. */
  error?: string
  /** The provider's HTTP status when the run failed with one. */
  status?: number
  /** Tool calls whose arguments did not fit the tool, or that named no tool. The model was told each time. */
  invalidCalls: { name: string; input: unknown }[]
}

export const DEFAULT_MAX_STEPS = 60
const NETWORK_WAITS_MS = [2000, 5000, 15_000]
const NO_CONNECTION = new Set(['UND_ERR_CONNECT_TIMEOUT', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_SOCKET'])
/** True when a call failed because the network did, not because the provider said no. */
function neverConnected(err: unknown, depth = 0): boolean {
  if (!err || typeof err !== 'object' || depth > 5) return false
  const e = err as { code?: unknown; cause?: unknown; errors?: unknown[] }
  return (typeof e.code === 'string' && NO_CONNECTION.has(e.code)) || neverConnected(e.cause, depth + 1) || (e.errors ?? []).some((x) => neverConnected(x, depth + 1))
}
/** How long one model call may take. A provider that accepts a request and never answers would otherwise hold a scan for good. */
export const STEP_TIMEOUT_MS = 3 * 60_000

/** The signal for one model call: the caller's, cut short by the time limit. */
export function callSignal(signal: AbortSignal | undefined, ms: number): { signal: AbortSignal; timedOut: () => boolean } {
  const limit = AbortSignal.timeout(ms)
  return { signal: signal ? AbortSignal.any([signal, limit]) : limit, timedOut: () => limit.aborted && signal?.aborted !== true }
}
export const timeoutText = (ms: number) => `The model did not answer within ${ms >= 60_000 ? `${Math.round(ms / 60_000)} minutes` : `${ms} ms`}.`
const RETRY_WAIT_MS = 2000
const SUMMARY = 200

const short = (text: string) => {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > SUMMARY ? one.slice(0, SUMMARY - 1) + '…' : one
}
const asText = (v: unknown) => (typeof v === 'string' ? v : (JSON.stringify(v) ?? ''))

/** Removes anything that looks like a credential, so an error can be stored and shown. */
export function scrub(message: string): string {
  return message
    .replace(/\b(Bearer|Basic)\s+[\w.~+/=-]+/gi, '$1 [removed]')
    .replace(/\b(sk|pk|rk|key|glpat|ghp|gho|ghs|github_pat|xox[abp])[-_][\w-]{6,}/gi, '[removed]')
    .replace(/((?:api[-_]?key|token|secret|password|authorization)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1[removed]')
    .slice(0, 300)
}

function statusOf(err: unknown): number | undefined {
  const e = err as { statusCode?: unknown; status?: unknown } | null
  const s = e?.statusCode ?? e?.status
  return typeof s === 'number' ? s : undefined
}
const isAbort = (err: unknown, signal?: AbortSignal) => signal?.aborted === true || (err instanceof Error && err.name === 'AbortError')

/**
 * Runs one conversation: the model calls tools until it stops, the step limit or the token budget
 * is reached, the caller aborts, or the provider fails twice in a row on the same step.
 *
 * A failed provider call is retried once after two seconds. Tool arguments that do not fit a
 * tool's schema go back to the model as an error result and the run continues.
 */
export async function runAgent(opts: {
  model: LanguageModel
  system: string
  prompt: string
  tools: ToolSet
  budget: Budget
  /** The part of a scan this conversation belongs to, for the token breakdown. */
  phase?: TokenPhase
  maxSteps?: number
  signal?: AbortSignal
  onEvent?: (e: AgentEvent) => void
  /** Checked after each step; true ends the run as done, for work that is complete once a tool has recorded it. */
  finished?: () => boolean
  /** The wait before a retry. Replaced in tests. */
  sleep?: (ms: number) => Promise<void>
  /** The time limit of one model call. Replaced in tests. */
  stepTimeoutMs?: number
}): Promise<AgentResult> {
  const { model, system, tools, budget, signal } = opts
  const maxSteps = opts.maxSteps ?? DEFAULT_MAX_STEPS
  const stepTimeoutMs = opts.stepTimeoutMs ?? STEP_TIMEOUT_MS
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const emit = (e: AgentEvent) => opts.onEvent?.({ ...e, summary: short(e.summary) })
  const messages: ModelMessage[] = [{ role: 'user', content: opts.prompt }]
  const invalidCalls: AgentResult['invalidCalls'] = []
  let tokens = 0

  for (let step = 0; step < maxSteps; step++) {
    if (signal?.aborted) return { stopReason: 'aborted', tokens, invalidCalls }
    if (budget.used >= budget.limit) return { stopReason: 'budget', tokens, invalidCalls }

    let result: Awaited<ReturnType<typeof generateText>> | undefined
    for (let attempt = 0; !result; attempt++) {
      const limit = callSignal(signal, stepTimeoutMs)
      try {
        result = await generateText({ model, system, messages, tools, stopWhen: isStepCount(1), maxRetries: 0, abortSignal: limit.signal })
        // Gemini ends a reply this way (MALFORMED_FUNCTION_CALL) when its tool call was garbled. It is not finished, so it is asked again.
        if (result.finishReason === 'error' && !result.toolCalls.length) {
          tokens += spend(budget, result.usage, opts.phase ?? 'assess')
          const why = result.rawFinishReason
          result = undefined
          throw new Error(`The model's reply could not be read${why ? ` (${why})` : ''}.`)
        }
      } catch (err) {
        if (!limit.timedOut() && isAbort(err, signal)) return { stopReason: 'aborted', tokens, invalidCalls }
        const error = limit.timedOut() ? timeoutText(stepTimeoutMs) : scrub(err instanceof Error ? err.message : String(err))
        // A provider that answered with an error, or did not answer in time, gets one more try. A connection that
        // could not be made is a network that dropped, which often comes back within seconds, so it gets three more.
        const waits = !limit.timedOut() && neverConnected(err) ? NETWORK_WAITS_MS : [RETRY_WAIT_MS]
        if (attempt >= waits.length) {
          emit({ kind: 'error', summary: error })
          return { stopReason: 'error', tokens, error, status: statusOf(err), invalidCalls }
        }
        emit({ kind: 'retry', summary: `The provider failed (${error}). Trying ${attempt + 1 === waits.length ? 'once more' : 'again'}.` })
        await sleep(waits[attempt]!)
        if (signal?.aborted) return { stopReason: 'aborted', tokens, invalidCalls }
      }
    }
    if (!result) return { stopReason: 'error', tokens, error: 'The provider gave no reply.', invalidCalls }

    tokens += spend(budget, result.usage, opts.phase ?? 'assess')

    let calledTool = false
    for (const part of result.content) {
      if (part.type === 'tool-call') {
        calledTool = true
        emit({ kind: 'tool_call', name: part.toolName, summary: `${part.toolName} ${asText(part.input)}` })
        if ((part as { invalid?: boolean }).invalid) invalidCalls.push({ name: part.toolName, input: part.input })
      } else if (part.type === 'tool-result') {
        emit({ kind: 'tool_result', name: part.toolName, summary: asText(part.output) })
      } else if (part.type === 'tool-error') {
        emit({ kind: 'error', name: part.toolName, summary: scrub(part.error instanceof Error ? part.error.message : asText(part.error)) })
      } else if (part.type === 'text' && part.text.trim()) {
        emit({ kind: 'text', summary: part.text })
      }
    }
    messages.push(...result.response.messages)

    if (signal?.aborted) return { stopReason: 'aborted', tokens, invalidCalls }
    if (!calledTool || opts.finished?.()) return { stopReason: 'done', tokens, invalidCalls }
  }
  return { stopReason: 'max_steps', tokens, invalidCalls }
}
