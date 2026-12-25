import { useSyncExternalStore } from 'react'

export interface ListenerHub {
  subscribe(listener: () => void): () => void
  emit(): void
}

export function createListenerHub(): ListenerHub {
  const listeners = new Set<() => void>()
  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    emit() {
      for (const listener of [...listeners]) listener()
    }
  }
}

export function createAtom<T>(initial: T) {
  let value = initial
  const hub = createListenerHub()
  const get = (): T => value
  const set = (next: T): void => {
    if (Object.is(value, next)) return
    value = next
    hub.emit()
  }
  const use = (): T => useSyncExternalStore(hub.subscribe, get, get)
  return { get, set, subscribe: hub.subscribe, emit: hub.emit, use }
}
