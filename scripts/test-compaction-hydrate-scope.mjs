#!/usr/bin/env node
import './lib/test-isolate.mjs'
import { createCountingAssertions } from './lib/test-report.mjs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { importTestOutput } from './lib/test-bundle.mjs'
import { testModulePlugin } from './lib/test-module-stubs.mjs'

const root = await mkdtemp(join(tmpdir(), 'yan-hydrate-scope-'))
process.env.YAN_DATA_DIR = join(root, 'data')
process.env.YAN_PI_DIR = join(root, 'pi')
process.env.YAN_ATTACHMENTS_DIR = join(root, 'attachments')

const outfile = join(process.cwd(), 'out', 'test', 'compaction-hydrate-scope.mjs')
await mkdir(dirname(outfile), { recursive: true })
const { AgentController } = await importTestOutput({
  stdin: { contents: "export { AgentController } from './src/main/agent'", resolveDir: process.cwd(), loader: 'ts' },
  outfile,
  external: ['@modelcontextprotocol/sdk', '@modelcontextprotocol/sdk/*'],
  plugins: [testModulePlugin('hydrate-scope-electron-boundary', {
    namespace: "hydrate-electron",
    imports: [[/^electron$/, 'electron']],
    load: () => ({
        loader: 'js',
        contents: `
          export class BrowserWindow {}
          export const session = { fromPartition() {} }
          export const app = { getLocale: () => 'zh-CN', getPath: () => process.env.YAN_DATA_DIR, getVersion: () => '0.0.0', isPackaged: false }
          export const nativeImage = { createFromBuffer: () => ({ isEmpty: () => true, resize: () => ({}) }) }
          export const safeStorage = { isEncryptionAvailable: () => false }
          export const net = { fetch: globalThis.fetch }
          export const shell = { openExternal: async () => {} }
        `
      })
  })],
  logLevel: 'silent'
})

const history = (text) => ({ messages: [{ id: 'history:1', role: 'user', text, createdAt: 1 }], contextFrom: undefined })

function controller({ pushed, reportedSession, onRead }) {
  const ctl = new AgentController({ push: (event) => pushed.push(event), cwd: process.cwd() })
  ctl.state = { sessionId: 'a', sessionFile: join(root, 'a.jsonl'), cwd: process.cwd(), isStreaming: false, isCompacting: false }
  ctl.messages = [{ id: 'history:0', role: 'user', text: 'a 的旧内容', createdAt: 0 }]
  ctl.rpc = {
    running: true,
    command: async (type) => {
      if (type === 'get_state') return { success: true, data: { sessionId: reportedSession, sessionFile: join(root, `${reportedSession}.jsonl`), cwd: process.cwd() } }
      return { success: false }
    }
  }
  ctl.readHistoryOf = async () => {
    await onRead?.(ctl)
    return history('压缩后的内容')
  }
  ctl.reclaimSavedQueue = async () => {}
  ctl.refreshTodos = async () => {}
  ctl.maybeGenerateTitle = async () => {}
  return ctl
}

const syncs = (pushed) => pushed.filter((event) => event.ch === 'sync' || event.ch === 'sync-delta')
const { ok: check, count: checks } = createCountingAssertions("✓ ")

{
  const pushed = []
  const ctl = controller({ pushed, reportedSession: 'a' })
  await ctl.hydrate({ sessionId: 'a', sessionFile: join(root, 'a.jsonl') })
  check(ctl.messages[0]?.text === '压缩后的内容', '会话没变：压缩后的历史照常回填')
  check(syncs(pushed).length > 0, '会话没变：推送同步')
}

{
  const pushed = []
  const ctl = controller({ pushed, reportedSession: 'b' })
  await ctl.hydrate({ sessionId: 'a', sessionFile: join(root, 'a.jsonl') })
  check(ctl.messages[0]?.text === 'a 的旧内容', 'pi 已经切到别的会话：不回填、不覆盖当前消息')
  check(ctl.state.sessionId === 'a' && syncs(pushed).length === 0, '切会话时不改状态、不推送同步')
}

{
  const pushed = []
  const ctl = controller({
    pushed,
    reportedSession: 'a',
    onRead: (c) => {
      c.state = { ...c.state, sessionId: 'c', sessionFile: join(root, 'c.jsonl') }
      c.messages = [{ id: 'history:9', role: 'user', text: 'c 的内容', createdAt: 9 }]
    }
  })
  await ctl.hydrate({ sessionId: 'a', sessionFile: join(root, 'a.jsonl') })
  check(ctl.messages[0]?.text === 'c 的内容', '读历史期间切到别的会话：旧会话的历史不写回')
  check(syncs(pushed).length === 0, '读历史期间切会话：不推送旧会话的同步')
}

{
  const piContext = [
    { role: 'compactionSummary', summary: 'x'.repeat(400), tokensBefore: 90_000 },
    { role: 'user', content: [{ type: 'text', text: 'y'.repeat(80) }, { type: 'image' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'z'.repeat(40) }, { type: 'toolCall', name: 'read', arguments: { path: 'a' } }] }
  ]
  const expected = 100 + Math.ceil((80 + 4800) / 4) + Math.ceil((40 + 4 + JSON.stringify({ path: 'a' }).length) / 4)
  const reopened = ({ tokens, last } = {}) => {
    const pushed = []
    const calls = []
    const ctl = controller({ pushed, reportedSession: 'a' })
    if (last) ctl.compactionState = { running: null, last }
    const base = ctl.rpc.command
    ctl.rpc.command = async (type) => {
      calls.push(type)
      if (type === 'get_session_stats') return { success: true, data: { toolCalls: 0, userMessages: 1, assistantMessages: 1, contextUsage: { tokens: tokens === undefined ? null : tokens, contextWindow: 200_000, percent: null } } }
      if (type === 'get_messages') return { success: true, data: { messages: piContext } }
      return base(type)
    }
    return { ctl, pushed, calls }
  }
  const statsOf = (pushed) => pushed.filter((event) => event.ch === 'stats').at(-1)?.payload?.contextUsage

  const fresh = reopened()
  await fresh.ctl.hydrate({ sessionId: 'a', sessionFile: join(root, 'a.jsonl') })
  const usage = statsOf(fresh.pushed)
  check(usage?.tokens === null && usage.compactedEstimate === expected, `重新打开已压缩会话：hydrate 推送的统计带压缩后估算 ${expected}，tokens 仍为 null`)
  check(fresh.ctl.state.lastCompaction === undefined, '重新打开时不伪造 lastCompaction（压缩标记/提示不受影响）')
  fresh.pushed.length = 0
  await fresh.ctl.refreshStats()
  check(statsOf(fresh.pushed)?.compactedEstimate === expected, 'refreshStats 同样带压缩后估算')

  const live = reopened({ last: { status: 'completed', endedAt: 1, afterTokens: 5_000 } })
  await live.ctl.refreshStats()
  check(!live.calls.includes('get_messages') && statsOf(live.pushed)?.compactedEstimate === undefined, '本进程内刚压缩（有 afterTokens）时不额外取消息，沿用 lastCompaction')

  const measured = reopened({ tokens: 12_345 })
  await measured.ctl.refreshStats()
  check(!measured.calls.includes('get_messages') && statsOf(measured.pushed)?.compactedEstimate === undefined, 'pi 已报实际用量时不追加估算')
}

await rm(root, { recursive: true, force: true })
console.log(`\n压缩后回填归属：${checks()} 项通过`)
