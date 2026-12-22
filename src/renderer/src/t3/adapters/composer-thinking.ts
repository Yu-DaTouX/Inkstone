import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useT } from '../../i18n'
import { currentThinkingLevels, useStore } from '../../state/store'
import { clampThinkingLevel } from '../../../../shared/model-capabilities'
import { thinkLevelLabel } from '../../state/think-label'
import {
  buildLockedReasoningDescriptor,
  buildReasoningDescriptor,
  buildTraitsTriggerDisplay,
  type SelectDescriptor,
  type TraitsTriggerDisplay
} from './model-traits'

const LOCKED_LEVELS = ['off'] as const

const EFFORT_HINT_LEVELS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

export const EFFORT_TITLE = 'Thinking'

type ThinkingRequest = { sessionId: string; owner: string; level: string }
type PendingThinking = ThinkingRequest | null

let pendingThinking: PendingThinking = null
let sendingThinking = false
let queuedThinking: PendingThinking = null
const pendingListeners = new Set<() => void>()

function setPendingThinking(next: PendingThinking): void {
  pendingThinking = next
  for (const listener of pendingListeners) listener()
}

function subscribePendingThinking(listener: () => void): () => void {
  pendingListeners.add(listener)
  return () => pendingListeners.delete(listener)
}

function pendingThinkingSnapshot(): PendingThinking {
  return pendingThinking
}

function thinkingOwner(state: ReturnType<typeof useStore.getState>): string {
  // 预览会话改档会先激活它，期间运行实例与 session 都会换；身份只看会话和模型，激活时连点的后几次才不会被丢掉
  const { session, peekedSessionId, pendingActivation } = state
  const model = session?.model ? `${session.model.provider}/${session.model.id}` : pendingActivation?.selection?.model
  return JSON.stringify([peekedSessionId ?? session?.sessionId, model])
}

async function sendThinking(request: ThinkingRequest): Promise<void> {
  sendingThinking = true
  try {
    const state = useStore.getState()
    if (thinkingOwner(state) === request.owner) await state.setThinking(request.level)
  } finally {
    const next = queuedThinking
    queuedThinking = null
    if (next && (next.owner !== request.owner || next.level !== request.level) && thinkingOwner(useStore.getState()) === next.owner) {
      void sendThinking(next)
    } else {
      sendingThinking = false
      setPendingThinking(null)
    }
  }
}

export function requestThinkingLevel(sessionId: string, level: string): void {
  const state = useStore.getState()
  if ((state.peekedSessionId ?? state.session?.sessionId) !== sessionId) return
  const request = { sessionId, owner: thinkingOwner(state), level }
  setPendingThinking(request)
  if (sendingThinking) {
    queuedThinking = request
    return
  }
  void sendThinking(request)
}

export function effortHint(t: ReturnType<typeof useT>, level: string): string {
  return EFFORT_HINT_LEVELS.has(level) ? t(`picker.effortHint.${level}` as 'picker.effortHint.off') : ''
}

export type ComposerTraitsAdapter = {
  descriptor: SelectDescriptor
  display: TraitsTriggerDisplay
  levels: readonly string[]
  unsupportedReason: string | null
  unsupportedShortLabel: string | null
  busy: boolean
  busyReason: string | null
  select: (value: string) => void
}

type ThinkingView = Pick<ReturnType<typeof useStore.getState>, 'session'> &
  Partial<Pick<ReturnType<typeof useStore.getState>, 'peekedSessionId' | 'pendingActivation'>>

export function selectComposerThinking({ session, peekedSessionId, pendingActivation }: ThinkingView) {
  const preview = session ? undefined : pendingActivation?.selection
  const antigravity = session ? session.model?.provider === 'antigravity' : !!preview?.model?.startsWith('antigravity/')
  return {
    antigravity,
    // 原生 pi 运行中改档由主进程直接交给 pi，从下一次模型请求生效，不需要在这里锁；只有 Antigravity 后端会在回合进行中拒绝。
    busy: antigravity && (!!session?.isStreaming || !!session?.isCompacting || !!session?.isAgentRunning),
    sessionId: peekedSessionId ?? session?.sessionId ?? '',
    storedLevel: session?.thinkingLevel || preview?.thinkingLevel || 'off',
    thinkingLevelsStatus: session?.thinkingLevelsStatus ??
      (antigravity && preview?.thinkingKnown && !preview.thinkingOptions ? 'unsupported' as const : undefined),
    options: antigravity ? session?.antigravity?.thinking?.options ?? preview?.thinkingOptions : undefined
  }
}

export function useComposerTraits(): ComposerTraitsAdapter | null {
  const t = useT()
  const { antigravity, busy, sessionId, storedLevel, thinkingLevelsStatus, options } = useStore(useShallow(selectComposerThinking))
  const owner = useStore(thinkingOwner)
  const levels = useStore(useShallow(currentThinkingLevels))
  const pending = useSyncExternalStore(subscribePendingThinking, pendingThinkingSnapshot)

  const level = pending?.owner === owner && (!antigravity || levels.includes(pending.level)) ? pending.level
    : antigravity ? storedLevel : clampThinkingLevel(storedLevel, levels)
  const explicitlyUnsupported = antigravity && thinkingLevelsStatus === 'unsupported'
  const unsupportedReason =
    levels.length > 1
      ? null
      : levels.length === 0 && !explicitlyUnsupported
        ? t('picker.thinkUnknown')
        : t('picker.thinkUnsupported')
  const unsupportedShortLabel =
    levels.length > 1
      ? null
      : levels.length === 0 && !explicitlyUnsupported
        ? t('picker.thinkUnknownShort')
        : t('picker.thinkUnsupportedShort')
  const descriptor = useMemo(() => {
    const labelOf = (value: string) => options?.find((option) => option.id === value)?.name ??
      (antigravity && !levels.length && !explicitlyUnsupported ? t('picker.thinkUnknownShort') : thinkLevelLabel(value))
    return buildReasoningDescriptor({
      levels,
      current: level,
      sectionLabel: t('picker.think'),
      levelLabel: labelOf
    }) ?? buildLockedReasoningDescriptor({
      sectionLabel: t('picker.think'),
      levelLabel: () => antigravity && levels.length === 1 ? labelOf(level) : labelOf('off')
    })
  }, [antigravity, explicitlyUnsupported, level, levels, options, t])

  const select = useCallback(
    (value: string) => {
      if (busy) return
      if (value !== level && sessionId) requestThinkingLevel(sessionId, value)
    },
    [busy, level, sessionId]
  )
  const busyReason = busy ? t('picker.thinkBusyAntigravity') : null

  return useMemo(() => descriptor ? {
    descriptor,
    display: buildTraitsTriggerDisplay(descriptor),
    levels: levels.length > 1 ? levels : LOCKED_LEVELS,
    unsupportedReason,
    unsupportedShortLabel,
    busy,
    busyReason,
    select
  } : null, [descriptor, levels, unsupportedReason, unsupportedShortLabel, busy, busyReason, select])
}
