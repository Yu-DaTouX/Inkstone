import { useEffect, useRef, useState } from 'react'
import { useStore, type Store } from './store'
import { useSessionScope } from './session-scope'

const STREAMING_INTERVAL_MS = 250

function streamingNow(s: Store): boolean {
  return !!s.session?.isStreaming || !!s.session?.isAgentRunning
}

export function useThrottledValue<T>(value: T, active: boolean, intervalMs = STREAMING_INTERVAL_MS): T {
  const [shown, setShown] = useState(value)
  const lastAt = useRef(0)
  useEffect(() => {
    if (Object.is(value, shown)) return undefined
    const wait = active ? Math.max(0, intervalMs - (performance.now() - lastAt.current)) : 0
    const timer = setTimeout(() => {
      lastAt.current = performance.now()
      setShown(() => value)
    }, wait)
    return () => clearTimeout(timer)
  }, [value, shown, active, intervalMs])
  return active ? shown : value
}

export function useStreamingThrottledStore<T>(
  selector: (s: Store) => T,
  intervalMs = STREAMING_INTERVAL_MS,
  equals: (a: T, b: T) => boolean = Object.is
): T {
  const selectorRef = useRef(selector)
  selectorRef.current = selector
  const equalsRef = useRef(equals)
  equalsRef.current = equals
  const scope = useSessionScope()
  const viewOf = (state: Store): Store => (scope ? scope.project(state) : state)
  // 初始化与订阅都只经 ref 取选择器：直接捕获参数会让常驻的订阅闭包一直留着首次渲染的选择器及其所在作用域
  const [value, setValue] = useState(() => selectorRef.current(viewOf(useStore.getState())))
  const valueRef = useRef(value)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    let lastAt = 0
    const publish = (): void => {
      timer = null
      lastAt = performance.now()
      const next = selectorRef.current(viewOf(useStore.getState()))
      if (equalsRef.current(next, valueRef.current)) return
      valueRef.current = next
      setValue(() => next)
    }
    publish()
    const unsubscribe = useStore.subscribe((state) => {
      const s = viewOf(state)
      if (equalsRef.current(selectorRef.current(s), valueRef.current)) return
      if (!streamingNow(s)) {
        if (timer) clearTimeout(timer)
        publish()
        return
      }
      if (timer) return
      timer = setTimeout(publish, Math.max(0, intervalMs - (performance.now() - lastAt)))
    })
    return () => {
      unsubscribe()
      if (timer) clearTimeout(timer)
    }
  }, [intervalMs, scope])

  return value
}
