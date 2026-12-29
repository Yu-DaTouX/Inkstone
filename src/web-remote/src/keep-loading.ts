const FIRST_RETRY_MS = 2_000
const MAX_RETRY_MS = 60_000

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      window.removeEventListener('online', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    window.addEventListener('online', done)
  })
}

/** 按需加载的模块在手机断网时会失败：隔一阵再试，恢复联网立即再试，直到成功 */
export async function keepLoading<T>(load: () => Promise<T>): Promise<T> {
  for (let wait = FIRST_RETRY_MS; ; wait = Math.min(wait * 2, MAX_RETRY_MS)) {
    try {
      return await load()
    } catch {
      await pause(wait)
    }
  }
}
