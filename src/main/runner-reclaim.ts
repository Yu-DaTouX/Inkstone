import type { SessionState, VisibleRunnerSession } from '../shared/ipc'

export const IDLE_RECLAIM_AFTER_MS = 60_000
export const IDLE_RECLAIM_SCAN_MS = 30_000
export const IDLE_RECLAIM_PRESSURE_MS = 20_000
export const MEMORY_PRESSURE_FREE_BYTES = 4 * 1024 * 1024 * 1024
// 关进程前要先备一次摘要的会话多留一会儿：几分钟内切回来的话，就省下这次摘要
export const IDLE_SUMMARY_HOLD_MS = 10 * 60_000

export function idleReclaimAfterMs(freeBytes: number | undefined): number {
  return freeBytes !== undefined && Number.isFinite(freeBytes) && freeBytes < MEMORY_PRESSURE_FREE_BYTES ? IDLE_RECLAIM_PRESSURE_MS : IDLE_RECLAIM_AFTER_MS
}

export interface IdleReclaimFacts {
  active: boolean
  hidden: boolean
  busy: boolean
  busyCwd: boolean
  ready: boolean
  dead?: boolean
  saved: boolean
  queued: boolean
  visible: boolean
  parentProtected: boolean
  restarting: boolean
  lastActiveAt: number
}

export function canReclaimIdle(facts: IdleReclaimFacts, now: number, afterMs = IDLE_RECLAIM_AFTER_MS): boolean {
  return !facts.active && !facts.hidden && !facts.busy && !facts.busyCwd && (facts.ready || facts.dead === true) && facts.saved &&
    !facts.queued && !facts.visible && !facts.parentProtected && !facts.restarting &&
    Number.isFinite(facts.lastActiveAt) && now - facts.lastActiveAt >= afterMs
}

const pathKey = (value: string): string => value.replaceAll('\\', '/').toLowerCase()

export class RunnerVisibility {
  private sessions: VisibleRunnerSession[] | null = null

  get focusedFile(): string | undefined {
    return this.sessions?.find((item) => item.focused)?.sessionFile
  }

  reset(): void {
    this.sessions = null
  }

  update(input: unknown): boolean {
    if (!Array.isArray(input) || input.length > 5) return false
    const sessions: VisibleRunnerSession[] = []
    for (const item of input) {
      if (!item || typeof item !== 'object') return false
      const { sessionId, sessionFile } = item
      if (sessionId !== undefined && (typeof sessionId !== 'string' || !sessionId || sessionId.length > 256)) return false
      if (sessionFile !== undefined && (typeof sessionFile !== 'string' || !sessionFile || sessionFile.length > 4096)) return false
      if (!sessionId && !sessionFile) return false
      sessions.push({ sessionId, sessionFile, focused: item.focused === true })
    }
    this.sessions = sessions
    return true
  }

  /** 分屏时这条会话接下来还留在屏幕上：要用的会话就在另一格，或者被换掉的不是它这一格 */
  staysOnScreen(state: Pick<SessionState, 'sessionId' | 'sessionFile'> | null, target: { sessionId?: string; sessionFile?: string }, active: boolean): boolean {
    if (!this.sessions || this.sessions.length < 2 || !this.includes(state)) return false
    return !active || this.includes({ sessionId: target.sessionId ?? '', sessionFile: target.sessionFile })
  }

  includes(state: { sessionId: string; sessionFile?: string } | null): boolean {
    if (!this.sessions) return true
    return this.sessions.some((item) =>
      (!!item.sessionId && item.sessionId === state?.sessionId) ||
      (!!item.sessionFile && !!state?.sessionFile && pathKey(item.sessionFile) === pathKey(state.sessionFile))
    )
  }
}
