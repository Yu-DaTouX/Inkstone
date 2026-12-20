import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { importTestBundle } from './lib/test-bundle.mjs'
import { testModulePlugin } from './lib/test-module-stubs.mjs'

const plugin = testModulePlugin('desktop-fixture', {
  namespace: 'fixture',
  imports: [[/^electron$/, 'electron'], [/\/computer-use$/, 'status'], [/\/runner-connections$/, 'runner'], [/\/paths$/, 'paths']],
  load: ({ path }) => ({ contents: {
    electron: 'export const Notification = { isSupported: () => false }',
    paths: 'export const YAN_DIR = process.cwd()',
    status: 'export const COMPUTER_USE_SERVER_ID = "windows-mcp"; export async function computerUseStatus() {return { supported:true, enabled:globalThis.enabled }}',
    runner: `export class RunnerMcpConnections {
      connectionManager() { return { isCua: () => true, callTool: globalThis.dispatch } }
      async close() {}
    }`
  }[path], loader: 'js' })
})
const { RemoteDesktopHost, runRemoteCommand, setRemoteController } = await importTestBundle({
  stdin: { resolveDir: process.cwd(), loader: 'ts', contents: `
    export { RemoteDesktopHost } from './src/main/remote-desktop-host'
    export { runRemoteCommand } from './src/main/agent-commands/remote-command'
    export { setRemoteController } from './src/main/remote-targets'
  ` }, plugins: [plugin]
})
const desktop = new RemoteDesktopHost()
const calls = []
const allowed = async () => true
const request = { tool: 'Snapshot', args: {}, channel: 'a'.repeat(32) }
globalThis.enabled = false
globalThis.dispatch = async (server, tool, args, options) => {
  calls.push({ server, tool, args, options })
  return { content: [{ type: 'text', text: 'Test window' }] }
}
try {
  assert.equal((await desktop.call('A', request, allowed)).status, 403)
  globalThis.enabled = true
  assert.equal((await desktop.call('A', request, async () => false)).status, 403)
  assert.equal((await desktop.call('A', { ...request, tool: 'OtherTool' }, allowed)).status, 400)
  assert.equal((await desktop.call('A', { ...request, args: { save_path: 'file' } }, allowed)).status, 400)
  assert.equal(calls.length, 0)
  assert.ok((await desktop.call('A', request, allowed)).ok)
  const click = { ...request, tool: 'Click', args: { label: 123 } }
  assert.equal((await desktop.call('B', click, allowed)).status, 409)
  assert.equal((await desktop.call('A', { ...click, channel: 'b'.repeat(32) }, allowed)).status, 409)
  assert.equal(calls.length, 1)
  desktop.stop('A')
  assert.equal((await desktop.call('A', click, allowed)).status, 409)

  let id = 'A'
  const alias = 'inkstone-test'
  setRemoteController({
    list: async () => [{ id, state: 'online', computerName: 'TEST', nickname: '设计电脑', ssh: { alias }, desktop: true }],
    desktop: async (expected, target, action) => {
      assert.equal(expected, id)
      assert.equal(target, alias)
      const reply = await desktop.call(id, action, allowed)
      assert.ok(reply.ok)
      return reply.data
    }
  })
  let grant = 'deny'
  const host = {
    cwd: () => process.cwd(), session: () => ({ sessionId: 'one' }), approvalOwner: () => ({ instanceId: 'test', generation: 1 }),
    confirmDanger: async input => {
      assert.equal(input.sessionGrant, false)
      assert.equal(JSON.parse(input.detail).target, alias)
      if (grant === 'switch') id = 'B'
      return { decision: grant === 'deny' ? 'deny' : 'allow' }
    }
  }
  const run = (target = alias) => runRemoteCommand(host, 'remote.desktop', { target, tool: 'Snapshot' })
  await assert.rejects(run('missing'), /Unknown/)
  await assert.rejects(run(), /denied/)
  grant = 'switch'
  await assert.rejects(run(), /changed/)
  assert.equal(calls.length, 1)
  grant = 'allow'
  const response = await run()
  assert.match(response.data.text, /external-content.*Test window/s)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].server, 'windows-mcp')
  assert.equal(calls[1].options.foregroundApproved, false)
  console.log('桌面连接开关、拒绝、主机与会话隔离、撤销和控制端审批通过（模拟 Cua）')
} finally {
  desktop.stop()
  delete globalThis.enabled
  delete globalThis.dispatch
}
