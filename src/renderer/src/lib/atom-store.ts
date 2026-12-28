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

export interface Atom<T> extends ListenerHub {
  get(): T
  set(next: T): void
}

export function createAtom<T>(initial: T): Atom<T> {
  let value = initial
  const hub = createListenerHub()
  const get = (): T => value
  const set = (next: T): void => {
    if (Object.is(value, next)) return
    value = next
    hub.emit()
  }
  return { get, set, subscribe: hub.subscribe, emit: hub.emit }
}

// React Compiler 只按名字认 hook：写成 atom.use() 会被当成普通调用缓存，重渲染时跳过，后面的 hook 全部错位（React #311）。
export function useAtom<T>(atom: Atom<T>): T {
  return useSyncExternalStore(atom.subscribe, atom.get, atom.get)
}
