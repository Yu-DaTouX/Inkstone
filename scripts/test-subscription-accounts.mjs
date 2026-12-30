import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import { pathToFileURL } from 'node:url'

const root = await mkdtemp(join(tmpdir(), 'subscription-accounts-'))
process.env.YAN_PI_DIR = join(root, 'pi')
process.env.YAN_DATA_DIR = join(root, 'yan')
await mkdir(process.env.YAN_PI_DIR, { recursive: true })
await writeFile(join(process.env.YAN_PI_DIR, 'models-store.json'), '{"anthropic":{}}')
await writeFile(join(process.env.YAN_PI_DIR, 'models.json'), '// 注释\n{"providers":{"anthropic":{"baseUrl":"https://proxy.test"},"other":{"apiKey":"other-secret"}}}')

const state = globalThis.__subscriptionFixture = { pings: [], fail: false }
const oauth = (key, active) => ({ key, active, credential: { type: 'oauth', access: `${key}-access`, refresh: `${key}-refresh`, expires: 1, accountId: `${key}-id` } })
state.accounts = [oauth('current', true), oauth('spare', false)]
state.ping = async (...args) => {
  const dir = args[4]
  const read = async (name) => dir && existsSync(join(dir, name)) ? readFile(join(dir, name), 'utf8') : undefined
  state.pings.push({ model: args[0], dir, auth: await read('auth.json'), models: await read('models.json'), store: await read('models-store.json') })
  if (state.legacy && !dir) throw state.legacy
  if (state.fail) throw new Error('model failed')
}
const stubs = {
  './auth-blip': 'export const providerUsesOAuth = async () => true',
  './claude-usage': 'export const claudeUsage = async (access) => ({ five_hour: { utilization: 7, resets_at: null }, access })',
  './codex-accounts': 'const s = globalThis.__subscriptionFixture; export const codexAccess = async () => ({access:"spare-access",accountId:"spare-id"}); export const codexInstances = async () => new Map([["openai-codex-2-aaaaaaaaaaaaaaaaaaaaaaaa","spare"]]); export const codexAccountTargets = async () => s.accounts; export const listCodexAccounts = async () => s.accounts',
  './oauth-accounts': 'const s = globalThis.__subscriptionFixture; export const freshClaudeAccount = async (key) => s.accounts.find((a) => key ? a.key === key : a.active); export const listOAuthAccounts = async () => ({ anthropic: s.accounts })',
  './plugin-completion': 'export class ModelCallError extends Error { kind = "legacy-codex" }; globalThis.__subscriptionFixture.Legacy = ModelCallError; export const completePluginText = (...args) => globalThis.__subscriptionFixture.ping(...args)',
  './quota': 'export const providerQuota = async () => ({ windows: ["current"] }); export const fetchCodexUsage = async (access, id) => ({ windows: [access, id] })'
}
await build({
  entryPoints: ['src/main/subscription-accounts.ts'], outfile: 'out/test/subscription-accounts.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent',
  plugins: [{ name: 'fixture', setup(b) {
    b.onResolve({ filter: /^\.\// }, (args) => stubs[args.path] ? { path: args.path, namespace: 'fixture' } : undefined)
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, (args) => ({ contents: stubs[args.path] }))
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'electron' }))
    b.onLoad({ filter: /.*/, namespace: 'electron' }, () => ({ contents: 'export const app = undefined; export const net = {}' }))
  } }]
})
const api = await import(pathToFileURL(join(process.cwd(), 'out/test/subscription-accounts.mjs')).href)
const signal = new AbortController().signal
const pings = state.pings

await api.sendSubscriptionPing('anthropic', 'anthropic/m', signal)
await api.sendSubscriptionPing('anthropic', 'anthropic/m', signal, 'current')
assert.deepEqual(pings.map((p) => p.dir), [undefined, undefined], '当前账号沿用 pi 自己的配置目录')

await api.sendSubscriptionPing('anthropic', 'anthropic/m', signal, 'spare')
const sent = pings.at(-1)
const auth = JSON.parse(sent.auth)
assert.deepEqual(Object.keys(auth), ['anthropic'])
assert.equal(auth.anthropic.access, 'spare-access')
assert.ok(!sent.auth.includes('spare-refresh'), '刷新令牌不进临时目录')
assert.ok(auth.anthropic.expires > Date.now() + 30 * 60_000, '子进程不会尝试刷新')
assert.deepEqual(JSON.parse(sent.models), { providers: { anthropic: { baseUrl: 'https://proxy.test' } } }, '只带这一家的模型配置')
assert.equal(sent.store, '{"anthropic":{}}')
assert.ok(!existsSync(sent.dir), '用完删除临时目录')

state.fail = true
await assert.rejects(api.sendSubscriptionPing('openai-codex', 'openai-codex/m', signal, 'spare'))
assert.equal(pings.at(-1).model, 'openai-codex-2-aaaaaaaaaaaaaaaaaaaaaaaa/m')
assert.equal(pings.at(-1).dir, undefined, '指定 ChatGPT 账号的定时请求通过宿主授权，不把凭据写进临时目录')
await assert.rejects(api.sendSubscriptionPing('openai-codex', 'openai-codex/m', signal, 'gone'), /account unavailable/)
state.fail = false
state.legacy = new state.Legacy()
await api.sendSubscriptionPing('openai-codex', 'openai-codex/m', signal, 'spare')
const oldPi = pings.at(-1)
assert.equal(oldPi.model, 'openai-codex/m')
assert.equal(JSON.parse(oldPi.auth)['openai-codex'].access, 'spare-access')
assert(!oldPi.auth.includes('spare-refresh') && !existsSync(oldPi.dir))
delete state.legacy
const count = pings.length
await assert.rejects(api.sendSubscriptionPing('anthropic', 'anthropic/m', signal, 'gone'))
assert.equal(pings.length, count, '已移除的账号不会改用当前账号发送')

assert.deepEqual(await api.subscriptionWindows('openai-codex', 'spare'), ['spare-access', 'spare-id'])
assert.deepEqual(await api.subscriptionWindows('openai-codex', 'current'), ['current'])
assert.equal(await api.subscriptionWindows('openai-codex', 'gone'), undefined)
assert.equal((await api.subscriptionWindows('anthropic', 'spare'))[0].used, 7)
assert.equal(await api.subscriptionSignedIn('anthropic', 'gone'), false)
assert.equal(await api.subscriptionAccountLabel('anthropic', 'spare'), '账号 2')
assert.equal(await api.subscriptionAccountLabel('anthropic'), undefined)
console.log('✓ 指定账号：隔离凭据、不带刷新令牌、用完即删、失效不串号、各查各的额度')
