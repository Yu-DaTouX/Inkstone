import { useMemo, useSyncExternalStore } from 'react'
import { parseViewed, serializeViewed, toggleViewed } from './pr-model'

const VIEWED_KEY = 'inkstone.github.pr.viewed'
const listeners = new Set<() => void>()
let unsaved: string | undefined

function readViewed(): string | null {
  if (unsaved !== undefined) return unsaved
  try {
    return localStorage.getItem(VIEWED_KEY)
  } catch {
    return null
  }
}

function subscribe(refresh: () => void): () => void {
  listeners.add(refresh)
  window.addEventListener('storage', refresh)
  return () => {
    listeners.delete(refresh)
    window.removeEventListener('storage', refresh)
  }
}

function changeViewed(key: string, on: boolean): void {
  const next = serializeViewed(toggleViewed(parseViewed(readViewed()), key, on))
  try {
    localStorage.setItem(VIEWED_KEY, next)
    unsaved = undefined
  } catch {
    unsaved = next
  }
  // storage 事件只通知其他窗口，同窗口内保留的 PR 页签需要主动同步。
  for (const listener of listeners) listener()
}

export function useViewedFiles(): [string[], typeof changeViewed] {
  const raw = useSyncExternalStore(subscribe, readViewed)
  return [useMemo(() => parseViewed(raw), [raw]), changeViewed]
}
