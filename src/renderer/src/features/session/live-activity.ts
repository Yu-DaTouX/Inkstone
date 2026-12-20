import { useEffect, useReducer, useRef } from 'react'
import type { UIToolCall } from '../../../../shared/ipc'
import { CATEGORY_GROUP, callCopyVars, specialGroup, type LiveActivityKind } from '../../../../shared/live-activity'
import { copyUsesClock, renderCopy, rotateCopy, STATUS_COPY_ROTATE_MS, type RotationState, type StatusCopyGroup, type StatusCopyVars } from '../../../../shared/status-copy'
import { useI18n } from '../../i18n'
import { holdRunLabel, liveToolGlowId, toolCategory, type HeldRunLabel } from './tool-run-model'
import { isCodeTool } from './turn-process'

export interface LiveActivity {
  kind: LiveActivityKind
  group: StatusCopyGroup
  vars: StatusCopyVars
}

const MEMORY_GROUPS: ReadonlySet<StatusCopyGroup> = new Set<StatusCopyGroup>(['memSearch', 'memRead', 'memWrite', 'memUpdate', 'memForget'])
const NO_VARS: StatusCopyVars = {}

export function runningActivity(calls: readonly UIToolCall[]): LiveActivity | null {
  const id = liveToolGlowId(calls)
  const call = id ? calls.find((item) => item.id === id) : undefined
  if (!call) return null
  const vars = callCopyVars(call.name, call.args)
  const special = specialGroup(call.name, call.args)
  if (special && MEMORY_GROUPS.has(special)) return { kind: 'memory', group: special, vars }
  if (call.status === 'pending') return { kind: 'tool', group: 'pending', vars: NO_VARS }
  if (special) return { kind: 'tool', group: special, vars }
  const category = toolCategory(call)
  const group = category === 'command' && isCodeTool(call) ? 'code' : CATEGORY_GROUP[category] ?? 'other'
  return { kind: 'tool', group, vars }
}

export function liveActivity(input: { calls: readonly UIToolCall[]; thinking: boolean; replying?: boolean }): LiveActivity | null {
  return runningActivity(input.calls)
    ?? (input.thinking ? { kind: 'think', group: 'think', vars: NO_VARS } : input.replying ? { kind: 'reply', group: 'reply', vars: NO_VARS } : null)
}

export function activityKey(activity: Pick<LiveActivity, 'group' | 'vars'> | null): string | null {
  if (!activity) return null
  return activity.group === 'other' || activity.group === 'mcp' ? `${activity.group}:${activity.vars.server ?? ''}:${activity.vars.tool ?? ''}` : activity.group
}

// 阶段可能在几百毫秒内来回切换，每个提示至少停留 RUN_LABEL_HOLD_MS 再换，避免文字和动画闪烁
export function useHeldActivity(next: LiveActivity | null): LiveActivity | null {
  'use no memo'
  const [, wake] = useReducer((n: number) => n + 1, 0)
  const ref = useRef<{ held: HeldRunLabel; value: LiveActivity | null } | null>(null)
  const key = activityKey(next)
  const { held, wakeAt } = holdRunLabel(ref.current?.held ?? null, { key, label: '' }, Date.now())
  const value = held.key === key ? next : ref.current?.value ?? next
  ref.current = { held, value }
  useEffect(() => {
    if (wakeAt === null) return undefined
    const timer = setTimeout(wake, Math.max(0, wakeAt - Date.now()))
    return () => clearTimeout(timer)
  }, [wakeAt])
  return value
}

const CLOCK_FROM_MS = 5000

// 同一状态每 3 秒换一条文案（最近 3 条不重复）；{seconds} 取本状态持续的秒数
export function useStatusCopy(group: StatusCopyGroup | null, vars: StatusCopyVars = NO_VARS, key: string | null = group): { text: string; label: string } | null {
  'use no memo'
  const { lang } = useI18n()
  const [, wake] = useReducer((n: number) => n + 1, 0)
  const ref = useRef<RotationState | null>(null)
  const now = Date.now()
  let state: RotationState | null = null
  let all = vars
  if (group && key) {
    const prior = ref.current?.key === key ? ref.current : null
    const elapsed = prior ? now - prior.since : 0
    all = { ...vars, seconds: elapsed >= CLOCK_FROM_MS ? Math.floor(elapsed / 1000) : undefined }
    state = rotateCopy(ref.current, { key, group, vars: all, now })
  }
  ref.current = state
  const ticking = !!group && !!state && copyUsesClock(group, state.index)
  const nextAt = state ? state.at + STATUS_COPY_ROTATE_MS : null
  useEffect(() => {
    if (nextAt === null) return undefined
    const wait = ticking ? 1000 - (Date.now() % 1000) : nextAt - Date.now()
    const timer = setTimeout(wake, Math.max(0, wait))
    return () => clearTimeout(timer)
  })
  if (!group || !state) return null
  const code = lang === 'en-US' ? 'en' : 'zh'
  return { text: renderCopy(group, state.index, code, all), label: renderCopy(group, 0, code, all) }
}
