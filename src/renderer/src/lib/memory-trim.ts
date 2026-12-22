const trimmers = new Set<() => void>()
const HIDDEN_TRIM_MS = 15_000
let installed = false

export function registerMemoryTrimmer(trim: () => void): () => void {
  trimmers.add(trim)
  return () => { trimmers.delete(trim) }
}

export function runMemoryTrim(): void {
  for (const trim of trimmers) {
    try {
      trim()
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
        if (document.visibilityState === 'hidden') runMemoryTrim()
      }, HIDDEN_TRIM_MS)
    }
  }
  document.addEventListener('visibilitychange', onVisibility)
}
