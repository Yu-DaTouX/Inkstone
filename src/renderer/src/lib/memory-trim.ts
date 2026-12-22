export type MemoryTrimReason = 'idle' | 'switch'

const trimmers = new Set<(reason: MemoryTrimReason) => void>()
const HIDDEN_TRIM_MS = 15_000
let installed = false

export function registerMemoryTrimmer(trim: (reason: MemoryTrimReason) => void): () => void {
  trimmers.add(trim)
  return () => { trimmers.delete(trim) }
}

export function runMemoryTrim(reason: MemoryTrimReason = 'idle'): void {
  for (const trim of trimmers) {
    try {
      trim(reason)
    } catch {
    }
  }
}

export function installRendererMemoryTrim(): void {
  if (installed || typeof document === 'undefined') return
  installed = true
  let timer = 0
  const onVisibility = (): void => {
    window.clearTimeout(timer)
    timer = 0
    if (document.visibilityState === 'hidden') {
      timer = window.setTimeout(() => {
        timer = 0
        if (document.visibilityState === 'hidden') runMemoryTrim('idle')
      }, HIDDEN_TRIM_MS)
    }
  }
  document.addEventListener('visibilitychange', onVisibility)
}
