import './lib/test-isolate.mjs'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const { keepLoading } = await importTestBundle({ entryPoints: ['src/web-remote/src/keep-loading.ts'], platform: 'neutral' })
  const listeners = new Set()
  const waits = []
  const realSetTimeout = globalThis.setTimeout
  globalThis.window = { addEventListener: (_, fn) => listeners.add(fn), removeEventListener: (_, fn) => listeners.delete(fn) }
  const settle = () => new Promise((resolve) => setImmediate(resolve))
  try {
    globalThis.setTimeout = (fn, ms) => { waits.push(ms); setImmediate(fn); return 0 }
    let calls = 0
    const value = await keepLoading(async () => { if (++calls < 8) throw new Error('offline'); return 'katex' })
    ok(value === 'katex' && calls === 8, '加载失败后继续重试直到成功', String(calls))
    ok(waits.join() === '2000,4000,8000,16000,32000,60000,60000', '重试间隔逐次加倍，最长一分钟', waits.join())
    ok(listeners.size === 0, '成功后不留联网监听')

    globalThis.setTimeout = () => 0
    calls = 0
    const pending = keepLoading(async () => { if (++calls < 2) throw new Error('offline'); return 'ok' })
    await settle()
    ok(calls === 1 && listeners.size === 1, '还没到重试时间就先等着')
    for (const fn of [...listeners]) fn()
    ok(await pending === 'ok' && calls === 2, '恢复联网时立即重试')
  } finally {
    globalThis.setTimeout = realSetTimeout
    delete globalThis.window
  }
})
