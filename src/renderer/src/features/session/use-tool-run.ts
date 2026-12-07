import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { toolExpansion } from './tool-expansion'
import { holdRunLabel, type HeldRunLabel } from './tool-run-model'
import { DEFAULT_TRANSCRIPT_VIEW, type TranscriptView } from './transcript-view-model'
import type { UIToolCall } from '../../../../shared/ipc'
import { argsRowDueAt } from './tool-summary'

export const ToolExpansionScope = createContext('')
export type ToolLocateTarget = { callId: string }
export const ToolLocateScope = createContext<ToolLocateTarget | null>(null)
export const ToolJumpScope = createContext<((messageId: string, callId: string) => Promise<boolean>) | null>(null)

export const TranscriptViewScope = createContext<TranscriptView>(DEFAULT_TRANSCRIPT_VIEW)

export function useTranscriptViewScope(): TranscriptView {
  return useContext(TranscriptViewScope)
}

export const AsideFitScope = createContext(false)

export function useAsideFit(): boolean {
  return useContext(AsideFitScope)
}

export function useToolExpansion(id: string, reveal?: ToolLocateTarget | null): [boolean | undefined, (open: boolean | undefined) => void] {
  const scope = useContext(ToolExpansionScope)
  const stored = useSyncExternalStore(toolExpansion.subscribe, () => toolExpansion.get(scope, id), () => toolExpansion.get(scope, id))
  useLayoutEffect(() => {
    if (reveal) toolExpansion.set(scope, id, true)
  }, [scope, id, reveal])
  return [stored, (open: boolean | undefined) => toolExpansion.set(scope, id, open)]
}

export function useHeldRunLabel(key: string | null, label: string): HeldRunLabel {
  const heldRef = useRef<HeldRunLabel | null>(null)
  const [, wake] = useState(0)
  const { held, wakeAt } = holdRunLabel(heldRef.current, { key, label }, Date.now())
  heldRef.current = held
  useEffect(() => {
    if (wakeAt === null) return undefined
    const timer = window.setTimeout(() => wake((n) => n + 1), Math.max(0, wakeAt - Date.now()))
    return () => window.clearTimeout(timer)
  }, [wakeAt])
  return held
}

export function useSettledToolRows(tools: UIToolCall[]): UIToolCall[] {
  'use no memo' // 渲染期读当前时间，编译器缓存后行不会按时收起
  const now = Date.now()
  let dueAt: number | null = null
  const visible = tools.filter((call) => {
    const due = argsRowDueAt(call)
    if (due === null || now >= due) return true
    dueAt = dueAt === null ? due : Math.min(dueAt, due)
    return false
  })
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (dueAt === null) return undefined
    const timer = window.setTimeout(() => setTick((n) => n + 1), Math.max(0, dueAt - Date.now()))
    return () => window.clearTimeout(timer)
  }, [dueAt, tick])
  return dueAt === null ? tools : visible
}
