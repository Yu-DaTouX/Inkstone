import { runSuite } from './lib/test-suite.mjs'
import assert from 'node:assert/strict'
import { withTestDir } from './lib/test-env.mjs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

await runSuite(import.meta.url, async (ok, compile) => {
  // test-quota-antigravity-text
  {
    const { AntigravityQuotaDetails, antigravityQuotaSummary } = await compile('src/renderer/src/features/workbench/AntigravityQuota.tsx', {
      jsx: 'automatic', loader: { '.css': 'empty' }, packages: 'external'
    })
    const now = new Date(2026, 10, 23, 12, 0).getTime()
    const model = { id: 'fixture-model' }
    const groups = [{ name: 'Fixture', models: [model.id], windows: [
      { id: 'five-hour', name: 'Five hour', period: '5h', remainingFraction: 0.75, resetAt: now + 90 * 60_000 },
      { id: 'week', name: 'Weekly', period: 'weekly', remainingFraction: 0.5, resetAt: now + 48 * 60 * 60_000 }
    ] }]
    const snapshot = { groups, staleSince: now, error: 'fixture timeout' }
    for (const [lang, expected] of [
      ['en-US', ['Refresh quota', 'Resets 13:30 · in 1h 30m', '25% used (75% remaining)', 'Showing the last successful allowance. fixture timeout', '5h 25% · Wk 50% · Stale']],
      ['zh-CN', ['刷新额度', '重置 13:30 · 1时30分后', '已用 25%（剩余 75%）', '正在显示上次成功查询的额度。fixture timeout', '5h 25% · 每周 50% · 旧数据']]
    ]) {
      const detail = renderToStaticMarkup(createElement(AntigravityQuotaDetails, { lang, now, model, quota: { snapshot, loading: false, refresh() {} } }))
      for (const phrase of expected.slice(0, -1)) ok(detail.includes(phrase), `${lang}：${phrase}`)
      ok(antigravityQuotaSummary(snapshot, model, lang) === expected.at(-1), `${lang}：额度摘要保留完整文案`)
    }
  }
  // test-quota-codex-network
  {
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
  }
  // test-quota-command
  {
    const { runQuotaCommand } = await compile('src/main/agent-commands/quota-command.ts')
    const now = new Date(2026, 11, 2, 19, 0).getTime()
    const hour = 3_600_000
    const report = {
      checkedAt: now,
      cards: [
        {
          key: 'yan:openai-codex:a',
          source: 'yan',
          provider: 'openai-codex',
          name: 'a',
          email: 'a@example.com',
          plan: 'plus',
          active: true,
          status: 'ok',
          windows: [
            { id: 'primary', label: '5 小时', used: 52, total: 100, resetAt: now + 5 * hour },
            { id: 'secondary', label: '本周', used: 8, total: 100, resetAt: now + 7 * 24 * hour }
          ],
          resetCredits: { count: 1, nextId: 'secret-id', nextExpiresAt: now + 23 * 24 * hour },
          checkedAt: now
        },
        { key: 'yan:anthropic:b', source: 'yan', provider: 'anthropic', name: 'b', status: 'error', error: 'HTTP 401', windows: [], checkedAt: now }
      ]
    }
    let providerCalls = 0
    const deps = {
      accounts: async () => report,
      provider: async (id) => {
        providerCalls += 1
        return { provider: id, supported: true, windows: [{ id: 'm', label: '本月', used: 3, total: 10 }], checkedAt: now }
      },
      now: () => now
    }

    const all = await runQuotaCommand(deps, {})
    ok(all.summary.kind === 'quota' && all.summary.count === 2, '默认列出全部账号')
    const codex = all.data.accounts[0]
    ok(codex.windows[0].usedPct === 52 && codex.windows[0].resetIn === '5h', '窗口给出已用百分比与距重置时长', JSON.stringify(codex.windows[0]))
    ok(codex.windows[1].resetIn === '7d', '超过一天的重置按天显示', codex.windows[1].resetIn)
    ok(codex.resetCredits.count === 1 && !JSON.stringify(all).includes('secret-id'), '重置卡只报数量与过期时间，不暴露卡 ID')
    ok(all.summary.lines[0].includes('5 小时 52%') && all.summary.lines[0].includes('[active]'), '摘要一行能看出用量与在用账号', all.summary.lines[0])
    ok(all.summary.lines[1].includes('error HTTP 401'), '查询失败的账号如实报错')

    const filtered = await runQuotaCommand(deps, { provider: 'Codex' })
    ok(filtered.summary.count === 1 && filtered.data.accounts[0].provider === 'openai-codex', '--provider 按供应商过滤且不分大小写')
    ok(providerCalls === 0, '账号里有匹配时不再单独查供应商')

    const other = await runQuotaCommand(deps, { provider: 'opencode-go' })
    ok(providerCalls === 1 && other.data.accounts[0].windows[0].usedPct === 30, '账号里没有时回退到供应商额度查询')
  }
  // test-quota-deepseek-pricing
  {
    const { deepseekPricePeriod } = await compile('src/shared/deepseek-pricing.ts')
    const cases = [
      ['2026-11-11T00:59:59.999Z', 'offPeak'],
      ['2026-11-11T01:00:00Z', 'peak'],
      ['2026-11-11T03:59:59.999Z', 'peak'],
      ['2026-11-11T04:00:00Z', 'offPeak'],
      ['2026-11-11T05:59:59.999Z', 'offPeak'],
      ['2026-11-11T06:00:00Z', 'peak'],
      ['2026-11-11T09:59:59.999Z', 'peak'],
      ['2026-11-11T10:00:00Z', 'offPeak'],
      ['2026-11-11T09:00:00+08:00', 'peak'],
      ['2026-11-11T12:00:00+08:00', 'offPeak'],
      ['2026-11-11T14:00:00+08:00', 'peak'],
      ['2026-11-11T18:00:00+08:00', 'offPeak'],
      ['2026-11-13T02:00:00Z', 'peak'],
      ['2026-11-14T02:00:00Z', 'offPeak'],
      ['2026-11-15T07:00:00Z', 'offPeak'],
      ['2026-11-16T02:00:00Z', 'peak'],
      ['2026-01-01T02:00:00Z', 'offPeak'],
      ['2026-01-02T07:00:00Z', 'offPeak'],
      ['2026-01-04T02:00:00Z', 'offPeak'],
      ['2026-02-14T07:00:00Z', 'offPeak'],
      ['2026-02-16T02:00:00Z', 'offPeak'],
      ['2026-02-23T07:00:00Z', 'offPeak'],
      ['2026-02-24T02:00:00Z', 'peak'],
      ['2026-02-28T07:00:00Z', 'offPeak'],
      ['2026-04-06T02:00:00Z', 'offPeak'],
      ['2026-05-01T07:00:00Z', 'offPeak'],
      ['2026-05-05T02:00:00Z', 'offPeak'],
      ['2026-05-06T02:00:00Z', 'peak'],
      ['2026-05-09T02:00:00Z', 'offPeak'],
      ['2026-06-19T02:00:00Z', 'offPeak'],
      ['2026-09-25T07:00:00Z', 'offPeak'],
      ['2026-10-01T02:00:00Z', 'offPeak'],
      ['2026-10-07T07:00:00Z', 'offPeak'],
      ['2026-10-08T02:00:00Z', 'peak'],
      ['2026-10-10T02:00:00Z', 'offPeak'],
      ['2027-01-01T02:00:00Z', 'offPeak'],
      ['2027-02-05T02:00:00Z', 'offPeak'],
      ['2027-02-12T07:00:00Z', 'offPeak'],
      ['2027-02-15T02:00:00Z', 'peak'],
      ['2027-04-05T02:00:00Z', 'offPeak'],
      ['2027-05-05T07:00:00Z', 'offPeak'],
      ['2027-06-09T07:00:00Z', 'offPeak'],
      ['2027-09-15T02:00:00Z', 'offPeak'],
      ['2027-10-07T07:00:00Z', 'offPeak'],
      ['2028-01-03T02:00:00Z', 'unknown'],
      ['2028-01-03T12:00:00Z', 'offPeak'],
      ['2028-01-02T02:00:00Z', 'offPeak']
    ]
    for (const [time, expected] of cases) {
      const actual = deepseekPricePeriod(Date.parse(time))
      ok(actual === expected, `${time} → ${expected}`, actual)
    }
    ok(deepseekPricePeriod(NaN) === 'unknown', '无效时间不编造峰谷状态')
    const prior = process.env.TZ
    try {
      for (const zone of ['America/Los_Angeles', 'Asia/Shanghai', 'Europe/London']) {
        process.env.TZ = zone
        ok(deepseekPricePeriod(Date.parse('2026-11-11T01:00:00Z')) === 'peak', `${zone} 本地时区不影响 UTC 峰价`)
        ok(deepseekPricePeriod(Date.parse('2026-02-23T07:00:00Z')) === 'offPeak', `${zone} 本地时区不影响中国节假日`)
      }
    } finally {
      if (prior === undefined) delete process.env.TZ
      else process.env.TZ = prior
    }
  }
  // test-quota-key-limits
  {
    const credentials = await compile('src/main/quota-credentials.ts')
    await withTestDir('key-limit-quota-', async (directory) => {
      const readAuth = async (provider) => (provider === 'vercel-ai-gateway' ? { type: 'api_key', key: 'vercel-fixture' } : undefined)
      ok((await credentials.resolveQuotaProviderCredential('vercel-ai-gateway', { agentDir: directory, env: {}, readAuth })).secret === 'vercel-fixture', 'Vercel AI Gateway 读 auth.json 里的 Key')
      await writeFile(join(directory, 'models.json'), JSON.stringify({ providers: { 'vercel-ai-gateway': { baseUrl: 'https://ai-gateway.vercel.sh.evil.test/v1', apiKey: 'must-not-send' } } }))
      const blocked = await credentials.resolveQuotaProviderCredential('vercel-ai-gateway', { agentDir: directory, env: {}, readAuth })
      ok(!blocked.secret && !!blocked.error, '地址不是官方 ai-gateway.vercel.sh 时不发送 Key')
    })

    const stubs = {
      electron: 'export const session = {}; export const net = { fetch: (...args) => globalThis.fetch(...args) }',
      './credentials': 'export const readAuthEntry = async () => undefined; export const resolveCodexAccountId = async () => undefined',
      './image-credentials': 'export const hostImageCredentials = { codex: async () => null }; export const imageCredentialsFor = () => ({ codex: async () => { throw Error("offline") } })',
      './quota-credentials': 'export const resolveQuotaProviderSecret = async () => "key-fixture"'
    }
    const quota = await compile('src/main/quota.ts', { plugins: [{ name: 'key-limit-fixture', setup(build) {
      build.onResolve({ filter: /^(?:electron|\.\/(?:credentials|image-credentials|quota-credentials))$/ }, (args) => ({ path: args.path, namespace: 'key-limit-fixture' }))
      build.onLoad({ filter: /.*/, namespace: 'key-limit-fixture' }, (args) => ({ contents: stubs[args.path], loader: 'js' }))
    } }] })
    const original = globalThis.fetch
    const seen = []
    const route = (table) => async (url, init) => {
      seen.push({ url: String(url), auth: init?.headers?.Authorization })
      const hit = table[String(url)]
      return hit === undefined ? new Response('{}', { status: 404 }) : typeof hit === 'number' ? new Response('{}', { status: hit }) : Response.json(hit)
    }
    try {
      globalThis.fetch = route({
        'https://openrouter.ai/api/v1/credits': { data: { total_credits: 20, total_usage: 5 } },
        'https://openrouter.ai/api/v1/key': { data: { limit: 10, limit_remaining: 7.5, limit_reset: 'monthly' } }
      })
      const transient = await quota.providerQuota('openai-codex-1-' + 'a'.repeat(24))
      ok(transient.supported && !!transient.error && !seen.length, '编号账号凭据暂时不可读时保留等待，不借用主账号')
      const both = await quota.providerQuota('openrouter')
      ok(seen.every((s) => s.auth === 'Bearer key-fixture') && seen.some((s) => s.url.endsWith('/api/v1/key')), 'OpenRouter 同时查账户余额和 Key 限额', JSON.stringify(seen))
      ok(both.remaining === 15 && both.balance?.amount === 15, 'OpenRouter 余额 = 充值 - 已用', JSON.stringify(both))
      ok(both.windows?.[0]?.total === 10 && both.windows[0].used === 2.5 && /每月|monthly/i.test(both.windows[0].label), 'OpenRouter Key 有上限时显示本月限额进度', JSON.stringify(both.windows))

      globalThis.fetch = route({
        'https://openrouter.ai/api/v1/credits': 403,
        'https://openrouter.ai/api/v1/key': { data: { limit: 50, limit_remaining: 50, limit_reset: null } }
      })
      const keyOnly = await quota.providerQuota('openrouter')
      ok(!keyOnly.error && keyOnly.windows?.[0]?.total === 50 && keyOnly.remaining === 50, '组织 Key 查不了余额时只显示 Key 限额', JSON.stringify(keyOnly))

      globalThis.fetch = route({
        'https://openrouter.ai/api/v1/credits': { data: { total_credits: 3, total_usage: 1 } },
        'https://openrouter.ai/api/v1/key': { data: { limit: null, limit_remaining: null } }
      })
      const noLimit = await quota.providerQuota('openrouter')
      ok(noLimit.remaining === 2 && !noLimit.windows?.length, 'Key 没设上限时只显示余额', JSON.stringify(noLimit))

      globalThis.fetch = route({ 'https://openrouter.ai/api/v1/credits': 401, 'https://openrouter.ai/api/v1/key': 401 })
      const denied = await quota.providerQuota('openrouter')
      ok(denied.supported && /401/.test(denied.error ?? ''), 'OpenRouter 两个接口都拒绝时报错', JSON.stringify(denied))

      seen.length = 0
      globalThis.fetch = route({ 'https://ai-gateway.vercel.sh/v1/credits': { balance: '95.50', total_used: '4.50', token_pass: { granted: '30', remaining: '12.34', resets_at: '2026-12-01T00:00:00.000Z' } } })
      const vercel = await quota.providerQuota('vercel-ai-gateway')
      ok(seen[0]?.url === 'https://ai-gateway.vercel.sh/v1/credits' && seen[0]?.auth === 'Bearer key-fixture', 'Vercel 查官方 /v1/credits', JSON.stringify(seen[0]))
      ok(vercel.remaining === 95.5 && vercel.balance?.amount === 95.5 && vercel.currency === 'USD', 'Vercel 余额按美元显示', JSON.stringify(vercel))
      const pass = vercel.windows?.[0]
      ok(pass?.id === 'token-pass' && pass.total === 30 && Math.abs(pass.used - 17.66) < 1e-9 && pass.resetAt === Date.parse('2026-12-01T00:00:00.000Z'), 'Vercel 有 Token Pass 时显示用量和重置时间', JSON.stringify(pass))

      globalThis.fetch = route({ 'https://ai-gateway.vercel.sh/v1/credits': { balance: '1.00', token_pass: null } })
      const plain = await quota.providerQuota('vercel-ai-gateway')
      ok(plain.remaining === 1 && !plain.windows?.length, '没有 Token Pass 时只显示余额', JSON.stringify(plain))

      globalThis.fetch = route({ 'https://ai-gateway.vercel.sh/v1/credits': 401 })
      const vDenied = await quota.providerQuota('vercel-ai-gateway')
      ok(vDenied.supported && /401/.test(vDenied.error ?? ''), 'Vercel Key 被拒时报错，不伪造余额', JSON.stringify(vDenied))
    } finally {
      globalThis.fetch = original
    }
  }
  // test-quota-moonshot
  {
    const credentials = await compile('src/main/quota-credentials.ts')
    await withTestDir('moonshot-quota-', async (directory) => {
      const readAuth = async (provider) => (provider === 'moonshotai-cn' ? { type: 'api_key', key: 'cn-fixture' } : undefined)
      ok((await credentials.resolveQuotaProviderCredential('moonshotai-cn', { agentDir: directory, env: {}, readAuth })).secret === 'cn-fixture', 'Kimi 国内站读 auth.json 里的 Key')
      await writeFile(join(directory, 'models.json'), JSON.stringify({ providers: { 'moonshotai-cn': { baseUrl: 'https://api.moonshot.cn.evil.test/v1', apiKey: 'must-not-send' } } }))
      const blocked = await credentials.resolveQuotaProviderCredential('moonshotai-cn', { agentDir: directory, env: {}, readAuth })
      ok(!blocked.secret && !!blocked.error, '地址不是官方 api.moonshot.cn 时不发送 Key')
    })

    const stubs = {
      electron: 'export const session = {}; export const net = { fetch: (...args) => globalThis.fetch(...args) }',
      './credentials': 'export const readAuthEntry = async () => undefined; export const resolveCodexAccountId = async () => undefined',
      './image-credentials': 'export const hostImageCredentials = { codex: async () => null }',
      './quota-credentials': 'export const resolveQuotaProviderSecret = async () => "kimi-fixture"'
    }
    const quota = await compile('src/main/quota.ts', { plugins: [{ name: 'moonshot-quota-fixture', setup(build) {
      build.onResolve({ filter: /^(?:electron|\.\/(?:credentials|image-credentials|quota-credentials))$/ }, (args) => ({ path: args.path, namespace: 'moonshot-fixture' }))
      build.onLoad({ filter: /.*/, namespace: 'moonshot-fixture' }, (args) => ({ contents: stubs[args.path], loader: 'js' }))
    } }] })
    const original = globalThis.fetch
    const seen = []
    try {
      globalThis.fetch = async (url, init) => {
        seen.push({ url: String(url), auth: init?.headers?.Authorization })
        return Response.json({ code: 0, data: { available_balance: 49.5, voucher_balance: 46.5, cash_balance: 3 }, status: true })
      }
      const cn = await quota.providerQuota('moonshotai-cn')
      ok(seen[0]?.url === 'https://api.moonshot.cn/v1/users/me/balance' && seen[0]?.auth === 'Bearer kimi-fixture', '国内站查 api.moonshot.cn 的余额接口', JSON.stringify(seen[0]))
      ok(cn.supported && cn.remaining === 49.5 && cn.currency === 'CNY', '国内站余额按人民币显示', JSON.stringify(cn))
      const global = await quota.providerQuota('moonshotai')
      ok(seen[1]?.url === 'https://api.moonshot.ai/v1/users/me/balance' && global.currency === 'USD', '国际站查 api.moonshot.ai，按美元显示', JSON.stringify(global))
      globalThis.fetch = async () => new Response('{}', { status: 401 })
      const denied = await quota.providerQuota('moonshotai-cn')
      ok(denied.supported && /401/.test(denied.error ?? ''), 'Key 被拒时报错，不伪造余额', JSON.stringify(denied))
    } finally {
      globalThis.fetch = original
    }
  }
})
