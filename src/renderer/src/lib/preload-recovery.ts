// 重新构建会替换 out/ 中带哈希的 chunk，已打开的旧窗口懒加载时会触发 vite:preloadError，此处自动重载一次。

const STALE_CHUNK_PATTERNS = [
  'failed to fetch dynamically imported module',
  'importing a module script failed',
  'error loading dynamically imported module',
  'unable to preload css'
]

export const PRELOAD_RELOAD_KEY = 'yan:preload-reload-at'

// 避免产物本身损坏时死循环刷新
export const PRELOAD_RELOAD_MIN_INTERVAL_MS = 60_000

export function isStaleChunkError(message: string): boolean {
  const text = message.toLowerCase()
  return STALE_CHUNK_PATTERNS.some((pattern) => text.includes(pattern))
}

export interface PreloadRecoveryDeps {
  // 调用方须先 preventDefault
  onPreloadError: (handler: () => void) => void
  reload: () => void
  now: () => number
  read: (key: string) => string | null
  write: (key: string, value: string) => void
}

export function installPreloadRecovery(deps: PreloadRecoveryDeps): void {
  deps.onPreloadError(() => {
    const last = Number(deps.read(PRELOAD_RELOAD_KEY) ?? 0)
    const now = deps.now()
    if (Number.isFinite(last) && last > 0 && now - last < PRELOAD_RELOAD_MIN_INTERVAL_MS) return
    try {
      deps.write(PRELOAD_RELOAD_KEY, String(now))
    } catch {
      // 存不下就不限频：宁可多刷一次，也不要停在错误页
    }
    deps.reload()
  })
}

export function installBrowserPreloadRecovery(): void {
  installPreloadRecovery({
    onPreloadError: (handler) => {
      window.addEventListener('vite:preloadError', (event) => {
        ;(event as Event).preventDefault()
        handler()
      })
    },
    reload: () => window.location.reload(),
    now: () => Date.now(),
    read: (key) => {
      try {
        return window.sessionStorage.getItem(key)
      } catch {
        return null
      }
    },
    write: (key, value) => {
      try {
        window.sessionStorage.setItem(key, value)
      } catch {
        // 隐私模式等场景拿不到 sessionStorage：退化成每次重载
      }
    }
  })
}
