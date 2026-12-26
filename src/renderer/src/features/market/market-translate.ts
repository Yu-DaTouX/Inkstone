import { useEffect, useRef, useState } from 'react'

export type MarketTranslateStatus = 'skip' | 'pending' | 'streaming' | 'done' | 'error'

export interface MarketTranslationState {
  status: MarketTranslateStatus
  original: string
  translated: string
  /** 流式渐进显示的当前译文片段 */
  displayText: string
  error?: string
}

const CJK_RE = /[\u4e00-\u9fff]/g
const LATIN_RE = /[A-Za-z]/g

export function needsChineseTranslation(text: string): boolean {
  const clean = text.trim()
  if (clean.length < 6) return false
  const cjk = (clean.match(CJK_RE) ?? []).length
  const latin = (clean.match(LATIN_RE) ?? []).length
  if (latin < 4) return false
  return cjk / Math.max(1, cjk + latin) < 0.15
}

const STORAGE_KEY = 'inkstone.market.trCache.v1'
const memCache = new Map<string, string>()

function loadSessionCache(): void {
  if (memCache.size > 0) return
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as Record<string, string>
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v) memCache.set(k, v)
    }
  } catch {}
}

function persistSessionCache(): void {
  try {
    const entries = [...memCache.entries()].slice(-160)
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)))
  } catch {}
}

interface TranslateJob {
  text: string
  priority: number
  alive: () => boolean
  resolve: (value: { ok: boolean; translated?: string; error?: string }) => void
}

const queue: TranslateJob[] = []
const inflight = new Map<string, Promise<{ ok: boolean; translated?: string; error?: string }>>()
let running = 0
const MAX_CONCURRENCY = 3

function pump(): void {
  while (running < MAX_CONCURRENCY && queue.length > 0) {
    queue.sort((a, b) => b.priority - a.priority)
    const job = queue.shift()!
    if (!job.alive()) {
      job.resolve({ ok: false })
      continue
    }
    const cached = memCache.get(job.text)
    if (cached) {
      job.resolve({ ok: true, translated: cached })
      continue
    }
    running += 1
    window.yan
      .translateText(job.text)
      .then((res) => {
        if (res.ok && res.text.trim()) {
          const value = res.text.trim()
          memCache.set(job.text, value)
          persistSessionCache()
          job.resolve({ ok: true, translated: value })
        } else {
          job.resolve({ ok: false, error: res.ok ? 'Empty translation' : res.error })
        }
      })
      .catch((error: unknown) => {
        job.resolve({ ok: false, error: error instanceof Error ? error.message : String(error) })
      })
      .finally(() => {
        running -= 1
        pump()
      })
  }
}

function enqueueTranslation(text: string, priority: number, alive: () => boolean): Promise<{ ok: boolean; translated?: string; error?: string }> {
  loadSessionCache()
  const cached = memCache.get(text)
  if (cached) return Promise.resolve({ ok: true, translated: cached })
  const existing = inflight.get(text)
  if (existing) return existing
  const promise = new Promise<{ ok: boolean; translated?: string; error?: string }>((resolve) => {
    queue.push({ text, priority, alive, resolve })
    pump()
  }).finally(() => {
    inflight.delete(text)
  })
  inflight.set(text, promise)
  return promise
}

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

export function useMarketTranslation(
  text: string,
  enabled: boolean,
  options: { priority?: number } = {}
): MarketTranslationState {
  const clean = text.trim()
  const shouldTranslate = enabled && needsChineseTranslation(clean)
  const priority = options.priority ?? 0

  const [state, setState] = useState<MarketTranslationState>(() => {
    loadSessionCache()
    if (!shouldTranslate) return { status: 'skip', original: clean, translated: '', displayText: '' }
    const hit = memCache.get(clean)
    if (hit) return { status: 'done', original: clean, translated: hit, displayText: hit }
    return { status: 'pending', original: clean, translated: '', displayText: '' }
  })

  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    let rafId = 0

    if (!shouldTranslate) {
      setState({ status: 'skip', original: clean, translated: '', displayText: '' })
      return () => { aliveRef.current = false }
    }

    loadSessionCache()
    const hit = memCache.get(clean)
    if (hit) {
      setState({ status: 'done', original: clean, translated: hit, displayText: hit })
      return () => { aliveRef.current = false }
    }

    setState({ status: 'pending', original: clean, translated: '', displayText: '' })

    void enqueueTranslation(clean, priority, () => aliveRef.current).then((res) => {
      if (!aliveRef.current) return
      if (!res.ok || !res.translated) {
        setState({ status: 'error', original: clean, translated: '', displayText: '', error: res.error })
        return
      }
      const full = res.translated
      if (prefersReducedMotion() || full.length <= 8) {
        setState({ status: 'done', original: clean, translated: full, displayText: full })
        return
      }
      // 逐字流式显现，让译文平滑流出且可实时对照原文
      const chars = Array.from(full)
      const total = chars.length
      const durationMs = Math.min(420, Math.max(180, total * 9))
      const start = performance.now()
      const step = (now: number): void => {
        if (!aliveRef.current) return
        const progress = Math.min(1, (now - start) / durationMs)
        const count = Math.max(1, Math.round(total * progress))
        const slice = chars.slice(0, count).join('')
        if (progress < 1) {
          setState({ status: 'streaming', original: clean, translated: full, displayText: slice })
          rafId = window.requestAnimationFrame(step)
        } else {
          setState({ status: 'done', original: clean, translated: full, displayText: full })
        }
      }
      rafId = window.requestAnimationFrame(step)
    })

    return () => {
      aliveRef.current = false
      if (rafId) window.cancelAnimationFrame(rafId)
    }
  }, [clean, shouldTranslate, priority])

  return state
}
