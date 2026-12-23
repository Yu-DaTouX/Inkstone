import assert from 'node:assert/strict'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  let attempts = 0
  let requests = 0
  let closes = 0
  let reloads = 0
  let system = 'DIRECT'
  let cached = system
  let route = ''
  let respond
  const quotaSession = {
    async setProxy(config) {
      if (++attempts === 1) throw new Error('proxy unavailable')
      route = `PROXY ${config.proxyRules.split(';')[0].split('=')[1]}`
    },
    async resolveProxy() { return route },
    async closeAllConnections() { closes++ },
    async fetch(url, init) {
      requests++
      assert.equal(init.redirect, 'error')
      assert.equal(init.credentials, 'omit')
      assert.equal(init.cache, 'no-store')
      assert.equal(init.method ?? 'GET', 'GET')
      assert.match(url, /^https:\/\/chatgpt\.com\/backend-api\/wham\/(usage|rate-limit-reset-credits)$/)
      return respond(url, init)
    }
  }
  const probe = {
    async setProxy(config) { assert.equal(config.mode, 'system') },
    async forceReloadProxyConfig() { reloads++; cached = system },
    async resolveProxy() { return cached }
  }
  globalThis.__quotaSessions = { fromPartition(name) {
    if (name === 'yan-pinned-probe') return probe
    assert.equal(name, 'yan-codex-quota')
    return quotaSession
  } }
  const quota = await compile(null, {
    stdin: { resolveDir: process.cwd(), contents: `export * from './src/main/codex-quota-network'; export { systemRoute, shutdownPinnedNetworkGuard } from './src/main/net/pinned-network'` },
    plugins: [{ name: 'codex-quota-network', setup(build) {
      build.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'fixture' }))
      build.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const session = globalThis.__quotaSessions' }))
    } }]
  })
  try {
    const query = (endpoint = 'usage') => quota.fetchCodexQuotaJson(endpoint, { Accept: 'application/json' })
    await assert.rejects(query(), /网络防护|Network protection/)
    ok(requests === 0, '防护失败时不发送额度凭据')
    respond = () => Response.json({ ready: true })
    await Promise.all([query(), query('rate-limit-reset-credits')])
    ok(attempts === 2 && requests === 2 && closes === 1 && reloads === 0, '并发查询共用防护，成功时不额外刷新代理')
    for (const [next, reason] of [['PROXY localhost:8001', 'ERR_BLOCKED_BY_CLIENT'], ['PROXY localhost:8002', 'ERR_TUNNEL_CONNECTION_FAILED'], ['DIRECT', 'ERR_NETWORK_CHANGED']]) {
      system = next
      const before = { requests, reloads, closes }
      respond = async url => {
        const current = await quota.systemRoute(url)
        if (current !== system) throw new Error(`net::${reason}`)
        return Response.json({ current })
      }
      const result = await Promise.all([query(), query('rate-limit-reset-credits')])
      ok(result.every(r => r.current === next) && requests === before.requests + 4 && reloads === before.reloads + 1 && closes === before.closes + 1, `${reason}：并发失败只刷新一次，重试使用 ${next}`)
    }
    const before = requests
    respond = () => { throw new Error('net::ERR_CONNECTION_RESET') }
    await assert.rejects(query(), /ERR_CONNECTION_RESET/)
    ok(requests === before + 2, '持续断网只重试一次')
    const reload = probe.forceReloadProxyConfig
    probe.forceReloadProxyConfig = async () => { throw new Error('proxy reload failed') }
    await assert.rejects(query(), /proxy reload failed/)
    probe.forceReloadProxyConfig = reload
    let timedOut = false
    respond = () => {
      if (timedOut) return Response.json({ ready: true })
      timedOut = true
      throw new DOMException('timeout', 'TimeoutError')
    }
    ok((await query()).ready, '代理刷新失败不会锁住后续查询，超时后仍可重连')
    const stable = reloads
    for (const status of [401, 403, 429, 503]) {
      respond = () => new Response(null, { status })
      await assert.rejects(query(), new RegExp(`HTTP ${status}`))
    }
    respond = () => { throw new Error('net::ERR_CERT_AUTHORITY_INVALID') }
    await assert.rejects(query(), /ERR_CERT_AUTHORITY_INVALID/)
    respond = () => new Response('not json')
    await assert.rejects(query(), SyntaxError)
    ok(reloads === stable, 'HTTP、证书和解析错误不触发重试')
    let finish
    const body = new Promise(resolve => { finish = resolve })
    let count = 0
    respond = url => {
      if (url.endsWith('credits')) return { ok: true, json: () => body }
      if (++count === 1) throw new Error('net::ERR_CONNECTION_CLOSED')
      return Response.json({ ready: true })
    }
    const batch = Promise.all([query(), query('rate-limit-reset-credits')])
    await new Promise(resolve => setImmediate(resolve))
    ok(reloads === stable && count === 1, '重连等待同批响应体读完')
    finish({ credits: [] })
    const result = await batch
    ok(result[0].ready && result[1].credits.length === 0 && count === 2, '只重发失败的请求')
  } finally {
    await quota.shutdownPinnedNetworkGuard()
    delete globalThis.__quotaSessions
  }
})
