import { useSyncExternalStore } from 'react'
import { createListenerHub } from '../../lib/atom-store'

const LINGER_MS = 1500

const active = new Map<string, string>()
const lingering = new Map<string, ReturnType<typeof setTimeout>>()
const hub = createListenerHub()
let snapshot: ReadonlyMap<string, string> = new Map()
const seen = new Set<string>()
let seenSnapshot: ReadonlySet<string> = new Set()

function publish(): void {
  snapshot = new Map(active)
  hub.emit()
}

export function forgetTerminalActivity(id: string): void {
  clearTimeout(lingering.get(id))
  lingering.delete(id)
  active.delete(id)
  if (!seen.delete(id)) return
  seenSnapshot = new Set(seen)
  publish()
}

export function noteTerminalAgent(id: string, phase: 'start' | 'end', action: string): void {
  const timer = lingering.get(id)
  if (timer) {
    clearTimeout(timer)
    lingering.delete(id)
  }
  if (phase === 'start') {
    if (!seen.has(id)) {
      seen.add(id)
      seenSnapshot = new Set(seen)
    }
    active.set(id, action)
    publish()
    return
  }
  if (!active.has(id)) return
  lingering.set(
    id,
    setTimeout(() => {
      lingering.delete(id)
      active.delete(id)
      publish()
    }, LINGER_MS)
  )
}

export const useTerminalAgentActivity = (): ReadonlyMap<string, string> => useSyncExternalStore(hub.subscribe, () => snapshot, () => snapshot)
export const useTerminalAgentSeen = (): ReadonlySet<string> => useSyncExternalStore(hub.subscribe, () => seenSnapshot, () => seenSnapshot)
