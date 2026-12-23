import { runSuite } from './lib/test-suite.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

await runSuite(import.meta.url, async (ok, compile) => {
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
})
