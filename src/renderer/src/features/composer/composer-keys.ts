export interface ComposerKeyEvent {
  key: string
  shiftKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  defaultPrevented: boolean
  nativeEvent: { isComposing?: boolean; keyCode?: number; repeat?: boolean }
  preventDefault: () => void
}

export interface ComposerPasteEvent {
  clipboardData: DataTransfer
  preventDefault: () => void
}

export type ComposerKeyAction = 'none' | 'newline' | 'steer' | 'followUp' | 'abort' | 'armAbort'

export interface ComposerKeyState {
  running: boolean
  compacting: boolean
  sendKey: string
  hasText: boolean
  hasAttachments: boolean
  lastEsc: number
}

export interface ComposerKeyInput extends ComposerKeyState {
  event: ComposerKeyEvent
  completionHandled: boolean
  now: number
}

export interface ComposerKeyPlan {
  action: ComposerKeyAction
  preventDefault: boolean
  lastEsc: number
}

export const ESC_ARM_WINDOW_MS = 500

export function roundRunningOf(input: {
  runnerRunning: boolean
  isStreaming?: boolean
  isCompacting?: boolean
}): boolean {
  return input.runnerRunning || input.isStreaming === true || input.isCompacting === true
}

export function holdsSendDuringCompaction(session: { isCompacting?: boolean; compaction?: unknown } | null | undefined): boolean {
  return session?.isCompacting === true || !!session?.compaction
}

export function viewRunnerRunning(state: {
  runners: ReadonlyArray<{ id: string; runId?: string; sessionId?: string; running: boolean }>
  activeRunnerId: string | null
  peekedSessionId: string | null
}): boolean {
  const runner = state.runners.find((item) => (item.runId ?? item.id) === state.activeRunnerId)
  if (!runner?.running) return false
  return !state.peekedSessionId || !runner.sessionId || runner.sessionId === state.peekedSessionId
}

export function isComposingKey(event: ComposerKeyEvent): boolean {
  return !!event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
}

export const POST_COMPOSITION_GUARD_MS = 300

const COMPOSITION_MODIFIER_KEYS: ReadonlySet<string> = new Set([
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'AltGraph',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'Process',
  'Dead',
  'Unidentified'
])

export interface CompositionGuard {
  markCompositionStart(): void
  markCompositionEnd(now: number): void
  shouldBlockEnter(event: ComposerKeyEvent, now: number, plainEnterSends?: boolean): boolean
}

/** 输入法确认候选词后，部分引擎会先派发 compositionend 再紧跟着派发普通 Enter keydown；在窗口期内拦截该虚假回车。 */
export function createCompositionGuard(windowMs = POST_COMPOSITION_GUARD_MS): CompositionGuard {
  let endedAt = -Infinity
  return {
    markCompositionStart(): void {
      endedAt = -Infinity
    },
    markCompositionEnd(now: number): void {
      endedAt = now
    },
    shouldBlockEnter(event: ComposerKeyEvent, now: number, plainEnterSends = true): boolean {
      const plainEnter = event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey
      if (isComposingKey(event)) return plainEnter
      if (!plainEnter) {
        // 组合结束后若已收到其他普通按键，说明用户开始继续输入，守卫立即复位
        if (!COMPOSITION_MODIFIER_KEYS.has(event.key)) endedAt = -Infinity
        return false
      }
      if (!plainEnterSends) {
        endedAt = -Infinity
        return false
      }
      if (Number.isFinite(endedAt) && now >= endedAt && now - endedAt < windowMs) {
        endedAt = -Infinity
        return true
      }
      return false
    }
  }
}

export const STRAY_ENTER_MS = 500

export function swallowsPendingCompletionKey(key: string): boolean {
  return key === 'Enter' || key === 'Tab'
}

export interface StrayEnterInput {
  event: ComposerKeyEvent
  until: number
  now: number
  plainEnterSends: boolean
}

export function swallowStrayEnter({ event, until, now, plainEnterSends }: StrayEnterInput): boolean {
  if (event.key !== 'Enter' || event.shiftKey || event.altKey) return false
  if (isComposingKey(event)) return false
  if (!(event.nativeEvent.repeat || now < until)) return false
  return event.metaKey || event.ctrlKey || plainEnterSends
}

export function plainEnterSends(running: boolean, sendKey: string): boolean {
  return running || sendKey !== 'ctrlEnter'
}

export function planComposerKey(input: ComposerKeyInput): ComposerKeyPlan {
  const { event, lastEsc } = input
  const idle: ComposerKeyPlan = { action: 'none', preventDefault: false, lastEsc }
  if (event.defaultPrevented || input.completionHandled || isComposingKey(event)) return idle

  if (
    input.running &&
    event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === 'q'
  ) {
    return { action: 'followUp', preventDefault: true, lastEsc }
  }

  if (event.key === 'Enter') {
    if (event.shiftKey) return { action: 'newline', preventDefault: false, lastEsc }
    if (!event.ctrlKey && !event.metaKey && !plainEnterSends(input.running, input.sendKey)) {
      return { action: 'newline', preventDefault: false, lastEsc }
    }
    const queued = input.running && (input.compacting || event.altKey)
    return { action: queued ? 'followUp' : 'steer', preventDefault: true, lastEsc }
  }

  if (event.key === 'Escape' && input.running) {
    if (input.hasText || input.hasAttachments) return idle
    if (input.now - lastEsc < ESC_ARM_WINDOW_MS) return { action: 'abort', preventDefault: true, lastEsc: 0 }
    return { action: 'armAbort', preventDefault: true, lastEsc: input.now }
  }

  return idle
}
