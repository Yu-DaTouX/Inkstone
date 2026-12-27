import { runSuite } from './lib/test-suite.mjs'
import { readFile } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { once } from 'node:events'
import { runInNewContext } from 'node:vm'

await runSuite(import.meta.url, async (ok) => {
  const source = await readFile('integrations/commandcode-proxy/proxy.mjs', 'utf8')
  const start = source.indexOf('async function handleMessages(')
  const handler = source.slice(start, source.indexOf('\n}', start) + 2)
  for (const phase of ['init', 'headers']) {
    let entered, complete, cancel
    const startWait = new Promise(resolve => { entered = resolve })
    const done = new Promise(resolve => { complete = resolve })
    const pause = signal => new Promise((_, reject) => {
      cancel = () => reject(new Error('test timeout'))
      signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })
      entered(signal)
    })
    const handle = runInNewContext(handler + '\nhandleMessages', {
      AbortController, readBody: async () => ({}), getApiKey: () => 'fixture', log() {},
      convertAnthropicToOpenAI: x => x, buildCcRequest: x => x,
      ensureInitialized: async (_, signal) => { if (phase === 'init') await pause(signal) },
      forwardToCC: (_, __, ___, signal) => pause(signal)
    })
    const server = createServer((req, res) => { void handle(req, res).then(complete, complete) })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const req = request({ hostname: '127.0.0.1', port: server.address().port, method: 'POST' })
    req.on('error', () => {})
    req.end()
    try {
      const signal = await Promise.race([startWait, done])
      req.destroy()
      await Promise.race([done, new Promise(resolve => setTimeout(resolve, 500))])
      ok(signal?.aborted === true, phase + ' 等待期间客户端断开立即取消上游')
    } finally {
      cancel?.()
      req.destroy()
      server.close()
    }
  }
})
