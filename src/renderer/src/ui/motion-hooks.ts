import { useEffect, useState, useSyncExternalStore } from 'react'
import { prefersReducedMotion, subscribeReducedMotion } from '../lib/reduced-motion'
import { createMotionHold, parseDuration, presenceNext, type PresenceState } from './motion-model'

export type MotionDuration = 'fast' | 'snap' | 'quick' | 'lag' | 'base' | 'sheet' | 'slow' | 'stagger' | '1' | '2' | '3'

const FALLBACK_MS: Record<MotionDuration, number> = { fast: 60, snap: 120, quick: 150, lag: 50, base: 200, sheet: 300, slow: 450, stagger: 40, 1: 100, 2: 160, 3: 240 }

export const MOTION_EASE = 'linear'

function hasDocumentRoot(): boolean {
  return typeof document !== 'undefined' && !!document.documentElement && typeof getComputedStyle === 'function'
}

// 减少动效时返回 0：CSS 那边由 base.css 压到近 0，JS 计时与 WAAPI 必须同步，否则卸载仍等完整时长
export function motionMs(name: MotionDuration): number {
  if (!hasDocumentRoot()) return FALLBACK_MS[name]
  if (prefersReducedMotion()) return 0
  return parseDuration(getComputedStyle(document.documentElement).getPropertyValue(`--dur-${name}`), FALLBACK_MS[name])
}

const hold = createMotionHold({
  frame: (callback) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(callback) : (setTimeout(callback, 16) as unknown as number)),
  cancel: (id) => (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame(id) : clearTimeout(id))
})

hold.subscribe((held) => {
  if (!hasDocumentRoot()) return
  const root = document.documentElement
  if (held) root.dataset.motionHold = '1'
  else delete root.dataset.motionHold
})

export function holdMotion(): void {
  hold.hold()
}

export function motionHeld(): boolean {
  return hold.held()
}

export function motionAllowed(): boolean {
  if (!hasDocumentRoot()) return false
  return !prefersReducedMotion() && !hold.held()
}

function reducedSnapshot(): boolean {
  return hasDocumentRoot() && prefersReducedMotion()
}

export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, reducedSnapshot, () => false)
}

export function useArrival(busy: boolean): boolean {
  const [seenBusy, setSeenBusy] = useState(busy)
  const [arrived, setArrived] = useState(false)
  if (seenBusy !== busy) {
    setSeenBusy(busy)
    setArrived(!busy && motionAllowed())
  }
  return arrived && !busy
}

export interface Presence {
  present: boolean
  closing: boolean
  entering: boolean
}

export function usePresence(open: boolean, { animate = true, exit = 'base' }: { animate?: boolean; exit?: MotionDuration | number } = {}): Presence {
  'use no memo' // 渲染期读动效暂停状态，编译器缓存会把暂停时算出的“跳过退场”一直沿用
  const reduced = useReducedMotion()
  const allowed = animate && !reduced
  const [state, setState] = useState<PresenceState>(open ? 'open' : 'closed')
  const [seenOpen, setSeenOpen] = useState(open)
  const [entering, setEntering] = useState(false)
  const next = presenceNext(state, open, allowed && !hold.held())
  if (next !== state) setState(next)
  if (seenOpen !== open) {
    setSeenOpen(open)
    setEntering(open && allowed && !hold.held())
  }
  useEffect(() => {
    if (state !== 'closing') return
    const timer = window.setTimeout(() => setState((current) => (current === 'closing' ? 'closed' : current)), typeof exit === 'number' ? exit : motionMs(exit))
    return () => window.clearTimeout(timer)
  }, [state, exit])
  return { present: next !== 'closed', closing: next === 'closing', entering: open && entering }
}

const claimedStamps = new Set<string>()

export function claimFreshArrival(scope: string, timestamp: number | undefined, maxAgeMs = 1500): boolean {
  if (!timestamp) return false
  const key = scope + ':' + timestamp
  if (claimedStamps.has(key) || Date.now() - timestamp > maxAgeMs || !motionAllowed()) return false
  claimedStamps.add(key)
  if (claimedStamps.size > 128) claimedStamps.delete(claimedStamps.values().next().value as string)
  return true
}
