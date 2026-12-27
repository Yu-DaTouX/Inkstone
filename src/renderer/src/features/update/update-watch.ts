import { create } from 'zustand'
import { updateChangedText, type AppUpdateStatus } from '../../../../shared/app-update'

const IDLE_POLL_MS = 60_000
const BUSY_POLL_MS = 3_000

export type UpdateNoticePhase = 'available' | 'manual' | 'downloaded' | 'introducing'

const windowSeen = (): boolean => document.visibilityState === 'visible' && document.hasFocus()

export function whenWindowSeen(run: () => void): () => void {
  const stop = (): void => {
    window.removeEventListener('focus', check)
    document.removeEventListener('visibilitychange', check)
  }
  const check = (): void => {
    if (!windowSeen()) return
    stop()
    run()
  }
  window.addEventListener('focus', check)
  document.addEventListener('visibilitychange', check)
  check()
  return stop
}

export const useAppUpdateStatus = create<{ status: AppUpdateStatus | null }>(() => ({ status: null }))

export async function manualUpdateStatus(version: string | undefined, downloadUrl?: string): Promise<AppUpdateStatus> {
  const status = await window.yan.appUpdate.status()
  if (!version || status.phase !== 'manual' || status.latest !== version || (downloadUrl && status.downloadUrl !== downloadUrl)) {
    throw new Error(updateChangedText())
  }
  return status
}

export function updateNoticePhase(status: AppUpdateStatus | null): UpdateNoticePhase | null {
  if (!status?.latest || status.installing || status.scheduled) return null
  if (status.introducing) return 'introducing'
  if (status.phase === 'available' || status.phase === 'manual' || status.phase === 'downloaded') return status.phase
  return null
}

// 主进程每 3 小时自己检查；这里只读本地状态，同一版本同一状态只提醒一次（关掉后不再冒出来）
export function watchAppUpdates(onNotice: (phase: UpdateNoticePhase, version: string) => void): () => void {
  const shown = new Set<string>()
  let timer = 0
  let stopped = false
  let stopWaiting: (() => void) | undefined
  const tick = (): void => {
    window.clearTimeout(timer)
    stopWaiting?.()
    stopWaiting = undefined
    void window.yan.appUpdate
      .status()
      .then((status) => {
        if (stopped) return
        useAppUpdateStatus.setState({ status })
        const phase = updateNoticePhase(status)
        const key = phase ? `${phase}:${status.latest}` : ''
        if (phase && status.latest && !shown.has(key) && (phase !== 'introducing' || windowSeen())) {
          shown.add(key)
          onNotice(phase, status.latest)
          // 用户看到提醒之后才开始自动安装
          if (phase === 'introducing') void window.yan.appUpdate.installLater(status.latest, true).catch(() => shown.delete(key))
        }
        // 窗口一被看到就提醒，不等下一次轮询
        if (phase === 'introducing' && !shown.has(key)) stopWaiting = whenWindowSeen(tick)
        const busy = status.phase === 'checking' || status.phase === 'downloading' || !!status.installing
        timer = window.setTimeout(tick, busy ? BUSY_POLL_MS : IDLE_POLL_MS)
      })
      .catch(() => {
        if (!stopped) timer = window.setTimeout(tick, IDLE_POLL_MS)
      })
  }
  tick()
  return () => {
    stopped = true
    window.clearTimeout(timer)
    stopWaiting?.()
  }
}
