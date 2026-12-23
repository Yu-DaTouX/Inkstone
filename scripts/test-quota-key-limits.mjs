import { runSuite } from './lib/test-suite.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

await runSuite(import.meta.url, async (ok, compile) => {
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
    './image-credentials': 'export const hostImageCredentials = { codex: async () => null }',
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
})
