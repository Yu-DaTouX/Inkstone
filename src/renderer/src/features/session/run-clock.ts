import { useEffect, useLayoutEffect, useState } from 'react'

type Listener = () => void

export interface VisibilityDocumentLike {
  readonly visibilityState: string
  addEventListener(type: 'visibilitychange', listener: () => void): void
  removeEventListener(type: 'visibilitychange', listener: () => void): void
}

export interface VisibilityClockOptions {
  intervalMs?: number
  now?: () => number
  doc?: VisibilityDocumentLike | null
  setIntervalFn?: typeof globalThis.setInterval
  clearIntervalFn?: typeof globalThis.clearInterval
}

export interface VisibilityClock {
  subscribe(listener: Listener): () => void
  read(): number
  isTicking(): boolean
}

const DEFAULT_INTERVAL_MS = 1000

/** 页面隐藏时停掉定时器与 React 通知，恢复可见时立刻补发最新时间戳，避免后台空转耗电。 */
export function createVisibilityClock(options: VisibilityClockOptions = {}): VisibilityClock {
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS
  const now = options.now ?? (() => Date.now())
  const doc = options.doc !== undefined ? options.doc : typeof document !== 'undefined' ? document : null
  const setIntervalFn = options.setIntervalFn ?? globalThis.setInterval.bind(globalThis)
  const clearIntervalFn = options.clearIntervalFn ?? globalThis.clearInterval.bind(globalThis)

  const listeners = new Set<Listener>()
  let current = 0
  let timer: ReturnType<typeof setInterval> | null = null
  let listeningVisibility = false

  const visible = (): boolean => !doc || doc.visibilityState !== 'hidden'

  const notify = (): void => {
    current = now()
    for (const listener of [...listeners]) listener()
  }

  const stopTimer = (): void => {
    if (timer === null) return
    clearIntervalFn(timer)
    timer = null
  }

  const startTimer = (): void => {
    if (timer !== null || !listeners.size || !visible()) return
    timer = setIntervalFn(() => {
      if (!visible()) {
        stopTimer()
        return
      }
      notify()
    }, intervalMs)
  }

  const onVisibilityChange = (): void => {
    if (!listeners.size) return
    if (!visible()) {
      stopTimer()
      return
    }
    const fresh = now()
    const stale = current === 0 || fresh - current >= intervalMs
    current = fresh
    startTimer()
    if (stale) for (const listener of [...listeners]) listener()
  }

  return {
    subscribe(listener: Listener): () => void {
      listeners.add(listener)
      const fresh = now()
      if (fresh > current) current = fresh
      if (doc && !listeningVisibility) {
        doc.addEventListener('visibilitychange', onVisibilityChange)
        listeningVisibility = true
      }
      startTimer()
      return () => {
        listeners.delete(listener)
        if (listeners.size > 0) return
        stopTimer()
        if (doc && listeningVisibility) {
          doc.removeEventListener('visibilitychange', onVisibilityChange)
          listeningVisibility = false
        }
        current = 0
      }
    },
    read(): number {
      if (current === 0) current = now()
      return current
    },
    isTicking(): boolean {
      return timer !== null
    }
  }
}

const defaultClock = createVisibilityClock()
const useClockEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

export function subscribeRunNow(listener: Listener): () => void {
  return defaultClock.subscribe(listener)
}

export function runNow(): number {
  return defaultClock.read()
}

export function elapsedSince(startedAt: number | null | undefined, now: number): number | null {
  if (typeof startedAt !== 'number' || !Number.isFinite(startedAt) || startedAt <= 0) return null
  return Math.max(0, now - startedAt)
}

export function useRunNow(active: boolean): number {
  const [now, setNow] = useState(runNow)
  useClockEffect(() => {
    if (!active) return undefined
    const off = subscribeRunNow(() => setNow(runNow()))
    setNow(runNow())
    return off
  }, [active])
  return now
}
