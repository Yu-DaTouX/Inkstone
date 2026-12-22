import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { importTestOutput } from './lib/test-bundle.mjs'
import { testModulePlugin } from './lib/test-module-stubs.mjs'

const root = await mkdtemp(join(tmpdir(), 'yan-agent-request-account-'))
process.env.YAN_DATA_DIR = join(root, 'data')
process.env.YAN_PI_DIR = join(root, 'pi')
process.env.YAN_ATTACHMENTS_DIR = join(root, 'attachments')

let checks = 0
const check = (condition, message, extra) => {
  assert.ok(condition, extra === undefined ? message : `${message}（${extra}）`)
  checks += 1
  console.log(`✓ ${message}`)
}

const outfile = join(process.cwd(), 'out', 'test', 'agent-request-account.mjs')
await mkdir(dirname(outfile), { recursive: true })
const { AgentController } = await importTestOutput({
  stdin: { contents: "export { AgentController } from './src/main/agent'", resolveDir: process.cwd(), loader: 'ts' },
  outfile,
  external: ['@modelcontextprotocol/sdk', '@modelcontextprotocol/sdk/*'],
  plugins: [testModulePlugin('electron-boundary', {
    namespace: "stub-electron",
    imports: [[/^electron$/, 'electron']],
    load: () => ({
        contents: `
          export class BrowserWindow { constructor() { throw new Error('requires Electron') } }
          export const session = { fromPartition() { throw new Error('requires Electron') } }
          export const app = { getLocale: () => 'zh-CN', getPath: () => process.env.YAN_DATA_DIR, getVersion: () => '0.0.0', isPackaged: false }
          export const nativeImage = { createFromBuffer: () => ({ isEmpty: () => true, resize: () => ({}) }) }
          export const safeStorage = { isEncryptionAvailable: () => false }
        `,
        loader: 'js'
      })
  })],
  logLevel: 'silent'
})

const REFRESH_FAILED = 'OAuth refresh failed for anthropic: invalid_grant'

function controller(active, provider = 'anthropic') {
  const ctl = new AgentController({ push: () => {}, cwd: process.cwd(), activeAccountKey: async (p) => active.key === undefined ? undefined : `${p}:${active.key}` })
  ctl.state = { sessionId: 'session-account', sessionFile: join(root, 'sessions', 'account.jsonl'), cwd: process.cwd(), model: { provider, id: 'm' } }
  return ctl
}

console.log('\n--- 请求开始时记下账号，出错时用它 ---')
{
  const active = { key: 'X' }
  const ctl = controller(active)
  ctl.handleEvent({ type: 'turn_start' })
  active.key = 'Y'
  check(await ctl.failedAccountOf(REFRESH_FAILED) === 'anthropic:X', '会话另一处已换到 Y 后，出错账号仍是发请求时的 X')
  ctl.handleEvent({ type: 'turn_start' })
  check(await ctl.failedAccountOf(REFRESH_FAILED) === 'anthropic:Y', '下一次请求开始时重新记录当时的活动账号')
}

console.log('\n--- 记不到就不标记 ---')
{
  const active = { key: 'X' }
  const ctl = controller(active)
  check(ctl.failedAccountOf(REFRESH_FAILED) === undefined, '没有请求开始记录时不取当前账号顶替')
  active.key = undefined
  ctl.handleEvent({ type: 'turn_start' })
  check(await ctl.failedAccountOf(REFRESH_FAILED) === undefined, '请求开始时匹配不到账号则没有出错账号')
}

console.log('\n--- 反例 ---')
{
  const active = { key: 'X' }
  const ctl = controller(active)
  ctl.handleEvent({ type: 'turn_start' })
  check(ctl.failedAccountOf('503 Service Unavailable') === undefined, '不是刷新失败的错误不取出错账号')
  ctl.state.model = { provider: 'openai-codex', id: 'm' }
  check(ctl.failedAccountOf('OAuth refresh failed for openai-codex: invalid_grant') === undefined, '服务商与请求开始时不同则不使用旧记录')
  const failing = new AgentController({ push: () => {}, cwd: process.cwd(), activeAccountKey: async () => { throw new Error('store broken') } })
  failing.state = { sessionId: 's', model: { provider: 'anthropic', id: 'm' } }
  failing.handleEvent({ type: 'turn_start' })
  check(await failing.failedAccountOf(REFRESH_FAILED) === undefined, '读取账号失败时按没有出错账号处理')
  const bare = new AgentController({ push: () => {}, cwd: process.cwd() })
  bare.state = { sessionId: 's', model: { provider: 'anthropic', id: 'm' } }
  bare.handleEvent({ type: 'turn_start' })
  check(bare.failedAccountOf(REFRESH_FAILED) === undefined, '宿主没有提供账号查询时不报错也不标记')
}

console.log('\n--- 刷新失败后只在有别的账号可用时续跑 ---')
{
  await mkdir(process.env.YAN_PI_DIR, { recursive: true })
  await writeFile(join(process.env.YAN_PI_DIR, 'auth.json'), JSON.stringify({ anthropic: { type: 'oauth', access: 'a', refresh: 'r', expires: 1 } }))
  const run = async (refreshFailed, account, failedKey = 'anthropic:X') => {
    const ctl = controller({ key: 'X' })
    let continued = 0
    ctl.switchSpareAccount = async () => account
    ctl.canAutoContinue = () => true
    ctl.continueAfterModelError = async () => { continued += 1; return true }
    const realSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = (fn, _ms, ...args) => realSetTimeout(fn, 0, ...args)
    try {
      const resumed = await ctl.continueAfterAuthBlip({ sessionId: 'session-account' }, 'anthropic', refreshFailed, Promise.resolve(failedKey))
      return { resumed, continued }
    } finally {
      globalThis.setTimeout = realSetTimeout
    }
  }
  const none = await run(true, null)
  check(none.resumed === false && none.continued === 0, '登录过期且没有备用账号时不自动续跑')
  const unknown = await run(true, null, undefined)
  check(unknown.resumed === false && unknown.continued === 0, '认不出失败账号时也不续跑')
  const switched = await run(true, { key: 'anthropic:Y', label: 'Y', switched: true })
  check(switched.resumed && switched.continued === 1, '换到备用账号后续跑一次')
  const recent = await run(true, { key: 'anthropic:Y', label: 'Y', switched: false })
  check(recent.resumed && recent.continued === 1, '别处已换过账号时照常续跑')
  const blip = await run(false, null)
  check(blip.resumed && blip.continued === 1, '普通 401 闪断仍续跑一次')
}

console.log(`\n${checks} 项通过`)
