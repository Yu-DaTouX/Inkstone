import type { CacheSnapshot } from 'virtua'
import type { Turn } from '../../../../shared/turns'
import { registerMemoryTrimmer } from '../../lib/memory-trim'

// 单位约等于一个可见字符；代码块、表格行和工具行的排版成本远高于同长度正文。
export const CONTENT_WEIGHT_LIMIT = 120_000
const FENCE_WEIGHT = 1_500
const TABLE_ROW_WEIGHT = 60
const TOOL_WEIGHT = 800

export function virtualizeSession(wasVirtual: boolean, turns: number, messages: number, weight = 0): boolean {
  const scale = wasVirtual ? 0.8 : 1
  return turns > 40 * scale || messages > 100 * scale || weight > CONTENT_WEIGHT_LIMIT * scale
}

function count(text: string, needle: string): number {
  let hits = 0
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) hits++
  return hits
}

function textWeight(text: string | undefined, scan: boolean): number {
  if (!text) return 0
  if (!scan) return text.length
  return text.length + (count(text, '```') >> 1) * FENCE_WEIGHT + count(text, '\n|') * TABLE_ROW_WEIGHT
}

function measureTurn(turn: Turn, scan: boolean): number {
  if (turn.kind !== 'assistant') return textWeight(turn.msg.text, scan)
  let weight = textWeight(turn.response?.text, scan) + turn.tools.length * TOOL_WEIGHT
  for (const part of turn.commentary) weight += textWeight(part.text, scan)
  return weight
}

const weights = new WeakMap<Turn, number>()

// 投影器按对象身份复用已完成的回合，只有新回合才扫描正文；流式回合每帧变化，只计长度。
export function turnWeight(turn: Turn): number {
  if (turn.kind === 'assistant' && turn.streaming) return measureTurn(turn, false)
  const saved = weights.get(turn)
  if (saved !== undefined) return saved
  const weight = measureTurn(turn, true)
  weights.set(turn, weight)
  return weight
}

export function sessionWeight(turns: readonly Turn[], stopAt = Infinity): number {
  let total = 0
  for (const turn of turns) {
    total += turnWeight(turn)
    if (total > stopAt) break
  }
  return total
}

const LIMIT = 16
interface Measurements {
  ids: readonly string[]
  width: number
  cache: CacheSnapshot
}
const measurements = new Map<string, Measurements>()

registerMemoryTrimmer((reason) => {
  if (reason === 'idle') measurements.clear()
})

export function readVirtualCache(identity: string, readLayout: () => { ids: readonly string[]; width: number }): CacheSnapshot | undefined {
  const saved = measurements.get(identity)
  if (!saved) return undefined
  const { ids, width } = readLayout()
  if (Math.abs(saved.width - width) > 1 || saved.ids.length !== ids.length || saved.ids.some((id, index) => id !== ids[index])) return undefined
  return saved.cache
}

export function saveVirtualCache(identity: string, ids: readonly string[], width: number, cache: CacheSnapshot): void {
  if (!identity || width <= 0 || !ids.length || cache[0].length !== ids.length) return
  measurements.delete(identity)
  measurements.set(identity, { ids: [...ids], width, cache })
  while (measurements.size > LIMIT) measurements.delete(measurements.keys().next().value!)
}
