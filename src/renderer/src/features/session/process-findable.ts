import type { TurnSegment } from '../../../../shared/turns'
import { commandOf } from './tool-run-model'
import { callPath } from './turn-changes'

const FINDABLE_CHAR_LIMIT = 24_000

function pushLine(out: string[], seen: Set<string>, raw: string | undefined | null, budget: { left: number }): void {
  if (!raw || budget.left <= 0) return
  const text = raw.replace(/\r\n/g, '\n').trim()
  if (!text || seen.has(text)) return
  seen.add(text)
  const slice = text.length > budget.left ? text.slice(0, budget.left) : text
  out.push(slice)
  budget.left -= slice.length + 1
}

function callQuery(args: unknown): string {
  if (!args || typeof args !== 'object') return ''
  const rec = args as Record<string, unknown>
  for (const key of ['query', 'pattern', 'url', 'description', 'title', 'prompt']) {
    if (typeof rec[key] === 'string' && rec[key].trim()) return rec[key] as string
  }
  return ''
}

/** 汇总折叠过程段里的旁白、思考与工具目标，写入 hidden="until-found" 容器以支持 Ctrl+F 命中后自动展开。 */
export function buildProcessFindableText(segments: readonly TurnSegment[], limit = FINDABLE_CHAR_LIMIT): string {
  if (!segments.length || limit <= 0) return ''
  const out: string[] = []
  const seen = new Set<string>()
  const budget = { left: limit }
  for (const segment of segments) {
    for (const note of segment.commentary) pushLine(out, seen, note.text, budget)
    if (segment.thinkingParts?.length) {
      for (const part of segment.thinkingParts) pushLine(out, seen, part.text, budget)
    } else {
      pushLine(out, seen, segment.thinking, budget)
    }
    for (const call of segment.tools) {
      pushLine(out, seen, call.name, budget)
      pushLine(out, seen, callPath(call), budget)
      pushLine(out, seen, commandOf(call), budget)
      pushLine(out, seen, callQuery(call.args), budget)
      if (call.status === 'error') pushLine(out, seen, call.output, budget)
    }
    if (budget.left <= 0) break
  }
  return out.join('\n')
}
