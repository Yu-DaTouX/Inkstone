import type { SessionStats, UIMessage, Usage } from './ipc'
import { isSubagentNotice } from './subagent-notice'
import { addUsage, cacheHitRate, hasUsageNumbers, waitSpansMs } from './turns'
import { ANTIGRAVITY_PROVIDER, type AntigravityUsage } from './antigravity'

export interface SessionMetrics {
  turns: number
  steps: number
  tps: number | null
  tpsPartial: boolean
  elapsedMs: number | null
  elapsedPartial: boolean
  modelMs: number | null
  modelPartial: boolean
  toolMs: number | null
  toolPartial: boolean
  ttftMs: number | null
  ttftPartial: boolean
  total: number | null
  input: number | null
  output: number | null
  cacheRead: number | null
  cacheWrite: number | null
  hitRate: number | null
  latestHitRate: number | null
  overheadExcluded: boolean
  partial: boolean
  source: 'stats' | 'messages' | 'none'
  cost: number | null
  costEstimated: number
  costZero: boolean
}

export interface SessionMetricsOptions {
  historyPartial?: boolean
  activeRunStartedAt?: number | null
  antigravity?: boolean
}

function nonNegative(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

function isNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function sanitizeUsage(usage: Usage | undefined): Usage | undefined {
  if (!usage) return undefined
  return {
    input: nonNegative(usage.input),
    output: nonNegative(usage.output),
    cacheRead: nonNegative(usage.cacheRead),
    cacheWrite: nonNegative(usage.cacheWrite),
    totalTokens: nonNegative(usage.totalTokens),
    cost: nonNegative(usage.cost),
    ...(nonNegative(usage.reasoning) > 0 ? { reasoning: nonNegative(usage.reasoning) } : {})
  }
}

const MIN_DECODE_MS = 150
const MAX_PLAUSIBLE_TPS = 5000

function visibleOutput(usage: Usage | undefined): number {
  if (!usage) return 0
  const hidden = Math.min(usage.reasoning ?? 0, usage.output)
  return usage.output - hidden
}

function effectiveMessages(messages: readonly UIMessage[]): UIMessage[] {
  const indexById = new Map<string, number>()
  const out: UIMessage[] = []
  for (const m of messages) {
    if (!m || typeof m.id !== 'string') continue
    if (m.question) continue
    if (m.role === 'user' && isSubagentNotice(m.text)) continue
    const firstAt = indexById.get(m.id)
    if (firstAt !== undefined) {
      out[firstAt] = m
      continue
    }
    indexById.set(m.id, out.length)
    out.push(m)
  }
  return out
}

export interface StepDecode {
  tokens: number
  ms: number
  estimated?: boolean
}

function firstTokenWait(m: UIMessage): number | null {
  const gt = m.generationTiming
  if (m.role !== 'assistant' || m.error || gt?.startEvent !== 'turn_start') return null
  return isNonNegative(gt.ttftMs) && isNonNegative(gt.durationMs) ? gt.ttftMs : null
}

const FLOOR_MIN_SAMPLES = 3

export function latencyFloor(messages: readonly UIMessage[]): number | null {
  let floor: number | null = null
  const seen = new Set<string>()
  for (const m of messages) {
    const wait = firstTokenWait(m)
    if (wait === null) continue
    seen.add(m.id)
    if (floor === null || wait < floor) floor = wait
  }
  return seen.size >= FLOOR_MIN_SAMPLES ? floor : null
}

function usageSample(m: UIMessage, floor: number | null): StepDecode | null {
  const gt = m.generationTiming
  const tokens = gt?.usageTokens
  if (!isNonNegative(tokens) || tokens <= 0 || !isNonNegative(gt?.usageMs)) return null
  const ms = gt.usageMs - (floor ?? 0) >= MIN_DECODE_MS ? gt.usageMs - (floor ?? 0) : gt.usageMs
  if (ms < MIN_DECODE_MS || tokens / (ms / 1000) > MAX_PLAUSIBLE_TPS) return null
  return { tokens, ms, estimated: true }
}

const ANTIGRAVITY_SINGLE_STEP_USAGE_RATIO = 4
const ANTIGRAVITY_SINGLE_STEP_USAGE_SLACK = 64

export function stepDecode(m: UIMessage, floor: number | null = null, multiStepTurn = false): StepDecode | null {
  if (m.role !== 'assistant') return null
  if (m.model?.startsWith(ANTIGRAVITY_PROVIDER + '/')) {
    const gt = m.generationTiming
    const sample = usageSample(m, floor)
    if (gt?.outputContinuous === false) return sample
    const tokens = m.antigravity?.usage?.visibleOutput
    const ms = m.antigravity?.outputSpanMs
    const textTokens = estimateTextTokens(m.text)
    const singleStepUsage = !multiStepTurn &&
      !m.toolCalls?.length &&
      textTokens > 0 &&
      isNonNegative(tokens) &&
      tokens > 0 &&
      tokens <= Math.max(ANTIGRAVITY_SINGLE_STEP_USAGE_SLACK, textTokens * ANTIGRAVITY_SINGLE_STEP_USAGE_RATIO)
    if (singleStepUsage && isNonNegative(ms) && ms >= MIN_DECODE_MS &&
      tokens / (ms / 1000) <= MAX_PLAUSIBLE_TPS) return { tokens, ms }
    if (sample) return sample
    const estMs = isNonNegative(gt?.outputDecodeMs) && gt.outputDecodeMs >= MIN_DECODE_MS
      ? gt.outputDecodeMs
      : !m.thinking && isNonNegative(gt?.decodeMs) && gt.decodeMs >= MIN_DECODE_MS
        ? gt.decodeMs
        : 0
    if (estMs < MIN_DECODE_MS || textTokens <= 0) return null
    if (textTokens / (estMs / 1000) > MAX_PLAUSIBLE_TPS) return null
    // Legacy ACP spans sometimes include an intervening thought. Allow for
    // small differences between the wall clock and the monotonic timer.
    if (gt?.outputContinuous === undefined && isNonNegative(gt?.decodeMs) &&
        (m.thinkingMs ?? 0) + estMs > gt.decodeMs + 50) return null
    return { tokens: textTokens, ms: estMs, estimated: true }
  }
  const gt = m.generationTiming
  const usage = sanitizeUsage(m.usage)
  if (floor !== null && firstTokenWait(m) !== null && gt) {
    const total = usage?.output ?? 0
    const span = gt.durationMs - floor
    if (total <= 0 || span < MIN_DECODE_MS || total / (span / 1000) > MAX_PLAUSIBLE_TPS) return null
    return { tokens: total, ms: span }
  }
  const tokens = visibleOutput(usage)
  const decodeMs = usage?.reasoning
    ? gt?.outputDecodeMs ?? (!m.thinking ? gt?.decodeMs : undefined)
    : gt?.decodeMs
  const ms = isNonNegative(decodeMs) ? decodeMs : 0
  if (tokens <= 0 || ms < MIN_DECODE_MS || tokens / (ms / 1000) > MAX_PLAUSIBLE_TPS) return null
  return { tokens, ms }
}

function historyDecode(messages: readonly UIMessage[], index: number, floor: number | null): StepDecode | null {
  const m = messages[index]
  const previous = messages[index - 1]
  // Before chunk continuity was recorded, progress text could start before
  // the previous tool finished and resume after the wait, all in one step.
  const start = m.timestamp
  if (m.model?.startsWith(ANTIGRAVITY_PROVIDER + '/') && m.generationTiming?.outputContinuous === undefined &&
      !m.generationTiming?.usageTokens && previous?.role === 'assistant' && isNonNegative(start) &&
      previous.toolCalls?.some((call) => call.endedAt !== undefined && call.endedAt > start)) return null
  return stepDecode(m, floor, previous?.role === 'assistant')
}

export function stepSpeeds(messages: readonly UIMessage[], limit: number): number[] {
  const out: number[] = []
  const msgs = effectiveMessages(messages)
  const floor = latencyFloor(msgs)
  for (let i = 0; i < msgs.length; i += 1) {
    const decode = historyDecode(msgs, i, floor)
    if (decode && decode.ms > 0) out.push(decode.tokens / (decode.ms / 1000))
  }
  return out.slice(Math.max(0, out.length - limit))
}

export function estimateTextTokens(text: string | undefined): number {
  if (!text) return 0
  if (text.length >= 256 && !/[^\x00-\x7f]/.test(text)) return Math.ceil(text.length / 4)
  let ascii = 0
  let other = 0
  for (let i = 0; i < text.length; i += 1) text.charCodeAt(i) < 128 ? (ascii += 1) : (other += 1)
  return Math.ceil(ascii / 4 + other)
}

export interface LiveStepSpeed {
  speed: number
  estimated: boolean
}

export type ThinkingVisibility = 'full' | 'summary'

const VISIBILITY_SAMPLES = 5
const VISIBILITY_MIN_THINKING_TOKENS = 20
const FULL_THINKING_MAX_RATIO = 2
const LIVE_USAGE_MIN_TOKENS = 16
const LIVE_USAGE_MIN_SHARE = 0.5

function outputContent(m: UIMessage): string {
  let content = m.text ?? ''
  for (const call of m.toolCalls ?? []) {
    if (typeof call.argsRaw === 'string') content += call.argsRaw
    else {
      try { content += JSON.stringify(call.args) ?? '' } catch { }
    }
  }
  return content
}

export function thinkingVisibility(settled: readonly UIMessage[], model?: string): ThinkingVisibility | null {
  let hidden = 0
  let shown = 0
  let samples = 0
  const msgs = effectiveMessages(settled)
  for (let i = msgs.length - 1; i >= 0 && samples < VISIBILITY_SAMPLES; i -= 1) {
    const m = msgs[i]
    if (m.role !== 'assistant' || m.error || !m.thinking) continue
    if (model && m.model && m.model !== model) continue
    const usage = sanitizeUsage(m.usage)
    if (!usage || usage.output <= 0) continue
    const thinking = estimateTextTokens(m.thinking)
    if (thinking < VISIBILITY_MIN_THINKING_TOKENS) continue
    hidden += usage.reasoning ?? Math.max(0, usage.output - estimateTextTokens(outputContent(m)))
    shown += thinking
    samples += 1
  }
  if (!samples || shown <= 0) return null
  return hidden / shown <= FULL_THINKING_MAX_RATIO ? 'full' : 'summary'
}

export function liveStepSpeed(m: UIMessage | null | undefined, floor: number | null = null, visibility: ThinkingVisibility | null = null): LiveStepSpeed | null {
  const decode = liveDecode(m, floor, visibility)
  return decode ? { speed: decode.tokens / (decode.ms / 1000), estimated: decode.estimated } : null
}

export const SPEED_WINDOW_MS = 60_000

export function windowSpeed(settled: readonly UIMessage[], live: UIMessage | null | undefined, floor: number | null = null, windowMs = SPEED_WINDOW_MS): LiveStepSpeed | null {
  const current = live ? liveDecode(live, floor, thinkingVisibility(settled, live.model)) : null
  let tokens = current?.tokens ?? 0
  let ms = current?.ms ?? 0
  let estimated = current?.estimated ?? false
  const msgs = effectiveMessages(settled)
  for (let i = msgs.length - 1; i >= 0 && ms < windowMs; i -= 1) {
    const decode = historyDecode(msgs, i, floor)
    if (!decode) continue
    tokens += decode.tokens
    ms += decode.ms
    estimated ||= decode.estimated === true
  }
  return tokens > 0 && ms >= MIN_DECODE_MS ? { speed: tokens / (ms / 1000), estimated } : null
}

function liveDecode(m: UIMessage | null | undefined, floor: number | null, visibility: ThinkingVisibility | null): (StepDecode & { estimated: boolean }) | null {
  if (!m || m.role !== 'assistant') return null
  if (m.model?.startsWith(ANTIGRAVITY_PROVIDER + '/')) {
    // ACP reports usage for the whole turn, not the live step; the host turns
    // its increments into per-step samples.
    const decode = stepDecode(m, floor, true)
    return decode ? { ...decode, estimated: true } : null
  }
  const output = estimateTextTokens(outputContent(m))
  const thinking = m.thinking ? estimateTextTokens(m.thinking) : 0
  const full = !!m.thinking && visibility === 'full'
  const reported = sanitizeUsage(m.usage)?.output ?? 0
  if (reported >= LIVE_USAGE_MIN_TOKENS && reported >= (output + (full ? thinking : 0)) * LIVE_USAGE_MIN_SHARE) {
    const decode = stepDecode(m, floor)
    return decode ? { ...decode, estimated: false } : null
  }
  const gt = m.generationTiming
  const ms = m.thinking && !full ? gt?.outputDecodeMs : gt?.decodeMs
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < MIN_DECODE_MS) return null
  const tokens = full ? output + thinking : output
  if (tokens <= 0) return null
  const speed = tokens / (ms / 1000)
  return speed > 0 && speed <= MAX_PLAUSIBLE_TPS ? { tokens, ms, estimated: true } : null
}

function turnCountsOf(msgs: readonly UIMessage[]): SessionTurnCounts {
  let turns = 0
  let steps = 0
  let pendingUser = false
  for (const m of msgs) {
    if (m.role === 'user') pendingUser = true
    else if (m.role === 'assistant') {
      steps += 1
      if (pendingUser) {
        turns += 1
        pendingUser = false
      }
    } else if (m.role === 'bash') {
      pendingUser = false
    }
  }
  return { turns, steps }
}

export interface SessionTurnCounts {
  turns: number
  steps: number
}

function isStepNoise(m: UIMessage): boolean {
  return !!m.question || m.role === 'note' || (m.role === 'user' && isSubagentNotice(m.text))
}

export function liveStepId(messages: readonly UIMessage[], streaming: boolean): string | null {
  if (!streaming) return null
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]
    if (!m || isStepNoise(m)) continue
    return m.role === 'assistant' && typeof m.id === 'string' ? m.id : null
  }
  return null
}

export interface LiveStepSplit {
  settled: readonly UIMessage[]
  live: UIMessage | null
}

export function splitLiveStep(messages: readonly UIMessage[], liveId: string | null): LiveStepSplit {
  if (liveId === null) return { settled: messages, live: null }
  let live: UIMessage | null = null
  const settled = messages.filter((m) => {
    if (m?.role !== 'assistant' || m.id !== liveId) return true
    live = m
    return false
  })
  return live ? { settled, live } : { settled: messages, live: null }
}

export function stepSpeed(m: UIMessage | null | undefined, floor: number | null = null): number | null {
  const decode = m ? stepDecode(m, floor) : null
  return decode && decode.ms > 0 ? decode.tokens / (decode.ms / 1000) : null
}

export function projectSessionMetrics(
  messages: readonly UIMessage[],
  stats: SessionStats | null | undefined,
  options?: SessionMetricsOptions
): SessionMetrics {
  const msgs = effectiveMessages(messages)
  const external = options?.antigravity === true
  if (external) stats = null
  const historyPartial = options?.historyPartial === true
  const { turns, steps } = turnCountsOf(msgs)

  const countedUntil = stats?.countedUntil
  let derived: Usage | undefined
  let uncounted: Usage | undefined
  let latestHitRate: number | null = null
  let missingUsage = false
  let observedUsage = false
  for (const m of msgs) {
    if (m.role !== 'assistant') continue
    const usage = sanitizeUsage(m.usage)
    if (hasUsageNumbers(usage)) {
      derived = addUsage(derived, usage)
      observedUsage = true
      if (countedUntil !== undefined && typeof m.timestamp === 'number' && (countedUntil === null || m.timestamp > countedUntil)) {
        uncounted = addUsage(uncounted, usage)
      }
      if (!m.error) latestHitRate = cacheHitRate(usage) ?? latestHitRate
    } else {
      missingUsage = true
    }
  }
  const derivedTotal = derived ? derived.input + derived.output + derived.cacheRead + derived.cacheWrite : 0
  const derivedPartial = observedUsage && missingUsage

  const statsTokens = stats?.tokens ? {
    input: nonNegative(stats.tokens.input) + (uncounted?.input ?? 0),
    output: nonNegative(stats.tokens.output) + (uncounted?.output ?? 0),
    cacheRead: nonNegative(stats.tokens.cacheRead) + (uncounted?.cacheRead ?? 0),
    cacheWrite: nonNegative(stats.tokens.cacheWrite) + (uncounted?.cacheWrite ?? 0),
    total:
      nonNegative(stats.tokens.total) +
      (uncounted ? uncounted.input + uncounted.output + uncounted.cacheRead + uncounted.cacheWrite : 0)
  } : null
  const statsTotal = statsTokens ? statsTokens.total : 0
  const statsStale = !!statsTokens && statsTotal < derivedTotal

  let total: number | null = null
  let input: number | null = null
  let output: number | null = null
  let cacheRead: number | null = null
  let cacheWrite: number | null = null
  let partial = false
  let source: SessionMetrics['source'] = 'none'
  const statsReportsNothing = !!statsTokens && statsTotal === 0 && !observedUsage && steps > 0
  if (statsTokens && !statsStale && !statsReportsNothing) {
    total = statsTokens.total
    input = statsTokens.input
    output = statsTokens.output
    cacheRead = statsTokens.cacheRead
    cacheWrite = statsTokens.cacheWrite > 0 ? statsTokens.cacheWrite : null
    source = 'stats'
    partial = missingUsage && statsTotal > 0 && !historyPartial
  } else if (derived) {
    total = derivedTotal
    input = derived.input
    output = derived.output
    cacheRead = derived.cacheRead
    cacheWrite = derived.cacheWrite > 0 ? derived.cacheWrite : null
    source = 'messages'
    partial = derivedPartial || statsStale || historyPartial
  }
  const summary = source === 'stats' ? stats?.overheadUsage : undefined
  const overheadExcluded = !!summary && summary.input + summary.cacheRead + summary.cacheWrite > 0
  const hitRate = total === null
    ? null
    : cacheHitRate({
        input: Math.max(0, (input ?? 0) - nonNegative(summary?.input)),
        output: 0,
        cacheRead: Math.max(0, (cacheRead ?? 0) - nonNegative(summary?.cacheRead)),
        cacheWrite: Math.max(0, (cacheWrite ?? 0) - nonNegative(summary?.cacheWrite)),
        totalTokens: 0,
        cost: 0
      })

  let modelMs: number | null = null
  let modelMissing = 0
  let modelLowerBound = false
  let decodeOut = 0
  let decodeTime = 0
  let tpsCovered = 0
  let tpsEligible = 0
  let ttftSum = 0
  let ttftCount = 0
  let ttftEligible = 0
  const floor = latencyFloor(msgs)
  for (let i = 0; i < msgs.length; i += 1) {
    const m = msgs[i]
    if (m.role !== 'assistant') continue

    const gt = m.generationTiming
    const marked = gt?.startEvent === 'turn_start'
    const durationMs = gt && isNonNegative(gt.durationMs) ? gt.durationMs : null
    if (durationMs === null) modelMissing += 1
    else {
      modelMs = (modelMs ?? 0) + durationMs
      if (!marked) modelLowerBound = true
    }

    const usage = sanitizeUsage(m.usage)
    const out = usage ? usage.output : 0
    if (!m.error && (out > 0 || !hasUsageNumbers(usage))) tpsEligible += 1
    if (!m.error && (out > 0 || m.text || m.toolCalls?.length)) ttftEligible += 1
    const decode = historyDecode(msgs, i, floor)
    if (decode) {
      decodeOut += decode.tokens
      decodeTime += decode.ms
      tpsCovered += 1
    }

    const ttft = gt && gt.startEvent === 'turn_start' && isNonNegative(gt.ttftMs) ? gt.ttftMs : null
    if (ttft !== null) {
      ttftSum += ttft
      ttftCount += 1
    }
  }
  const tps = decodeTime > 0 ? decodeOut / (decodeTime / 1000) : null
  const tpsPartial = tpsCovered < tpsEligible || (historyPartial && tps !== null)
  const modelPartial =
    (modelMs !== null && (modelMissing > 0 || modelLowerBound)) || (historyPartial && modelMs !== null)
  const ttftMs = ttftCount > 0 ? ttftSum / ttftCount : null
  const ttftPartial = (ttftCount > 0 && ttftCount < ttftEligible) || (historyPartial && ttftMs !== null)

  const toolIds = new Set<string>()
  const spans: { id: string; name: string; startedAt: number; endedAt: number }[] = []
  let toolTotal = 0
  for (const m of msgs) {
    for (const c of m.toolCalls ?? []) {
      if (!c || (c.serverSide && !external) || typeof c.id !== 'string' || toolIds.has(c.id)) continue
      toolIds.add(c.id)
      toolTotal += 1
      if (isNonNegative(c.startedAt) && isNonNegative(c.endedAt) && c.endedAt >= c.startedAt) {
        spans.push({ id: c.id, name: c.name, startedAt: c.startedAt, endedAt: c.endedAt })
      }
    }
  }
  let toolMs: number | null
  let toolPartial = false
  if (toolTotal === 0) toolMs = 0
  else if (spans.length === 0) toolMs = null
  else {
    toolMs = waitSpansMs(spans)
    toolPartial = spans.length < toolTotal
  }
  if (historyPartial && toolMs !== null) toolPartial = true

  let elapsedMs: number | null = null
  let hasUnmeasuredRun = false
  let firstAssistant: UIMessage | undefined
  for (const m of msgs) {
    if (m.role !== 'assistant') continue
    firstAssistant ??= m
    const timing = m.turnTiming
    if (!timing || !isNonNegative(timing.elapsedMs)) continue
    if (firstAssistant !== m && isNonNegative(firstAssistant.timestamp) && firstAssistant.timestamp < timing.startedAt - 1000) hasUnmeasuredRun = true
    elapsedMs = (elapsedMs ?? 0) + timing.elapsedMs
    firstAssistant = undefined
  }

  const activeRunStartedAt = options?.activeRunStartedAt
  const trailingUnmeasured = !!firstAssistant && (activeRunStartedAt == null || !isNonNegative(firstAssistant.timestamp) || firstAssistant.timestamp < activeRunStartedAt - 1000)
  let cost = stats?.cost === undefined ? null : nonNegative(stats.cost)
  const costEstimated = stats ? nonNegative(stats.costEstimated) : 0
  let externalHit: number | null = null
  if (external) {
    const turns = msgs.filter((m, index) => m.role === 'assistant' && msgs[index + 1]?.role !== 'assistant')
    const sum = (key: keyof AntigravityUsage): number | null => {
      const reported = turns.flatMap((m) => {
        const value = m.antigravity?.usage?.[key]
        return isNonNegative(value) ? [value] : []
      })
      if (reported.length && reported.length < turns.length) partial = true
      return reported.length ? reported.reduce((total, value) => total + value, 0) : null
    }
    input = sum('input')
    output = sum('output')
    cacheRead = sum('cacheRead')
    cacheWrite = sum('cacheWrite')
    total = sum('totalTokens')
    cost = sum('cost')
    if ([input, output, cacheRead, cacheWrite, total, cost].some((value) => value !== null)) source = 'messages'
    const hitTurns = turns.flatMap((m) => {
      const usage = m.antigravity?.usage
      return usage && isNonNegative(usage.input) && isNonNegative(usage.cacheRead) ? [usage] : []
    })
    const hitRead = hitTurns.reduce((total, usage) => total + (usage.cacheRead ?? 0), 0)
    const hitBase = hitTurns.reduce((total, usage) => total + (usage.input ?? 0) + (usage.cacheRead ?? 0) + (isNonNegative(usage.cacheWrite) ? usage.cacheWrite : 0), 0)
    if (hitBase > 0) externalHit = hitRead / hitBase * 100
    const latest = turns.at(-1)?.antigravity?.usage
    if (latest?.input != null && latest.cacheRead != null && latest.input + latest.cacheRead + (latest.cacheWrite ?? 0) > 0) {
      latestHitRate = latest.cacheRead / (latest.input + latest.cacheRead + (latest.cacheWrite ?? 0)) * 100
    }
    partial ||= historyPartial
  }
  const costZero = cost === 0 && total !== null && total > 0

  return {
    turns,
    steps,
    tps,
    tpsPartial,
    elapsedMs,
    elapsedPartial: hasUnmeasuredRun || trailingUnmeasured || historyPartial,
    modelMs,
    modelPartial,
    toolMs,
    toolPartial,
    ttftMs,
    ttftPartial,
    total,
    input,
    output,
    cacheRead,
    cacheWrite,
    hitRate: external ? externalHit : hitRate,
    latestHitRate,
    overheadExcluded,
    partial,
    source,
    cost,
    costEstimated,
    costZero
  }
}
