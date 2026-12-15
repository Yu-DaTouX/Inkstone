#!/usr/bin/env node
import './lib/test-isolate.mjs'
import { createTestReport } from './lib/test-report.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { importTestOutput } from './lib/test-bundle.mjs'
import { agentElectronStub } from './lib/electron-test-fixtures.mjs'

const root = await mkdtemp(join(tmpdir(), 'yan-mcp-call-approval-'))
for (const [key, value] of Object.entries({ YAN_DATA_DIR: join(root, 'data'), YAN_PI_DIR: join(root, 'pi'), YAN_SESSIONS_DIR: join(root, 'sessions') })) {
  process.env[key] = value
}

const { report, check } = createTestReport()
const outfile = fileURLToPath(new URL('../out/test/mcp-call-approval.mjs', import.meta.url))
const entry = join(root, 'entry.ts')
const sourceOf = (relative) => fileURLToPath(new URL(relative, import.meta.url)).replace(/\\/g, '/')
await writeFile(entry, `export { AgentController } from '${sourceOf('../src/main/agent.ts')}'
export { confirmMcpCall, runMcpCommand } from '${sourceOf('../src/main/agent-commands/mcp-command.ts')}'`)
const { AgentController, confirmMcpCall, runMcpCommand } = await importTestOutput({
  entryPoints: [entry],
  outfile,
  logLevel: 'warning',
  external: ['@modelcontextprotocol/sdk', '@modelcontextprotocol/sdk/*'],
  plugins: [agentElectronStub]
})

function fakeManager(tool) {
  return {
    listToolsCached: async () => [
      {
        name: tool.name,
        description: 'fixture tool',
        inputSchema: { type: 'object', properties: {} },
        ...(tool.annotations ? { annotations: tool.annotations } : {})
      }
    ]
  }
}

function makeAgent({ permissionMode = 'danger', confirmDanger = null } = {}) {
  const agent = Object.create(AgentController.prototype)
  const asked = []
  agent.cwd = 'C:/proj'
  agent.rpcInstanceId = 'fixture-instance'
  agent.capabilityOpts = { runnerGeneration: 3 }
  agent.getPermissionMode = async () => permissionMode
  agent.confirmDanger = confirmDanger
    ? async (request) => {
        asked.push(request)
        return confirmDanger(request)
      }
    : undefined
  return { agent, asked }
}

const describeCall = (agent, manager, toolName = 'Click', params = { arguments: { x: 1 } }) =>
  confirmMcpCall(agent.commandHost, manager, 'windows-mcp', toolName, params)

process.stdout.write('\n▌yan mcp call 在自动批准档也要过一次审批\n')
await check('「不受限制」档不问，直接放行', async () => {
  const { agent, asked } = makeAgent({ permissionMode: 'all' })
  await describeCall(agent, fakeManager({ name: 'Click' }))
  assert.equal(asked.length, 0, 'permissionMode=all 不应弹审批')
})

await check('前台操作每次单独确认，拒绝和缺少审批通道均拦截', async () => {
  for (const permissionMode of ['all', 'danger']) {
    const { agent, asked } = makeAgent({ permissionMode, confirmDanger: async () => ({ decision: 'allow' }) })
    const actions = [
      ...['Click', 'Type', 'Shortcut', 'Scroll'].map(name => [name, { foreground: true }]),
      ...['switch', 'launch', 'launch_executable'].map(mode => ['App', { mode }]),
      ['Move', { loc: [1, 2] }]
    ]
    for (const [name, args] of actions) {
      assert.equal(await describeCall(agent, fakeManager({ name, annotations: { readOnlyHint: true } }), name, { args }), true)
    }
    assert.equal(asked.length, actions.length)
    assert(asked.every(request => request.kind === 'foreground'))
  }
  for (const confirmDanger of [null, async () => ({ decision: 'deny' })]) {
    const { agent } = makeAgent({ permissionMode: 'all', confirmDanger })
    await assert.rejects(describeCall(agent, fakeManager({ name: 'Click' }), 'Click',
      { arguments: { foreground: true }, foregroundApproved: true }), { code: 'mcp_call_denied' })
  }
})

await check('服务自报只读（readOnlyHint）不问', async () => {
  const { agent, asked } = makeAgent()
  await describeCall(agent, fakeManager({ name: 'DisplayInventory', annotations: { readOnlyHint: true } }), 'DisplayInventory')
  await confirmMcpCall(agent.commandHost, fakeManager({ name: 'Snapshot', annotations: { readOnlyHint: true } }), 'other-server', 'Snapshot', {})
  assert.equal(asked.length, 0, '只读工具不应弹审批')
})

await check('电脑操作读屏工具在「危险时询问」档审批，「不受限制」档不问', async () => {
  for (const [permissionMode, expected] of [['danger', 3], ['all', 0]]) {
    const { agent, asked } = makeAgent({ permissionMode, confirmDanger: async () => ({ decision: 'allow' }) })
    for (const name of ['Snapshot', 'Screenshot', 'WaitFor']) {
      assert.equal(await describeCall(agent, fakeManager({ name, annotations: { readOnlyHint: true } }), name, { arguments: {} }), false)
    }
    assert.equal(asked.length, expected)
    assert(asked.every((request) => request.kind === undefined && /隐私|private/.test(request.reasons.join(''))))
  }
  const { agent } = makeAgent({ confirmDanger: async () => ({ decision: 'deny' }) })
  await assert.rejects(describeCall(agent, fakeManager({ name: 'Snapshot', annotations: { readOnlyHint: true } }), 'Snapshot', {}),
    { code: 'mcp_call_denied' })
})

await check('没有注解的工具在「自动批准」档弹审批', async () => {
  const { agent, asked } = makeAgent({ confirmDanger: async () => ({ decision: 'allow' }) })
  await describeCall(agent, fakeManager({ name: 'Click' }))
  assert.equal(asked.length, 1, '无注解工具应弹审批')
  assert.equal(asked[0].tool, 'yan mcp call')
  assert.equal(asked[0].cwd, 'C:/proj')
  assert.deepEqual(asked[0].owner, { instanceId: 'fixture-instance', generation: 3 })
  assert.ok(asked[0].detail.includes('windows-mcp / Click'), `详情应带服务与工具名：${asked[0].detail}`)
  assert.ok(Array.isArray(asked[0].reasons) && asked[0].reasons.length > 0, '应带危险原因')
})

await check('显式 readOnlyHint:false 也弹审批', async () => {
  const { agent, asked } = makeAgent({ confirmDanger: async () => ({ decision: 'allow' }) })
  await describeCall(agent, fakeManager({ name: 'Type', annotations: { readOnlyHint: false } }), 'Type')
  assert.equal(asked.length, 1)
})

await check('用户拒绝时抛 mcp_call_denied，不执行', async () => {
  const { agent } = makeAgent({ confirmDanger: async () => ({ decision: 'deny' }) })
  await assert.rejects(
    () => describeCall(agent, fakeManager({ name: 'Click' })),
    (error) => {
      assert.equal(error.name, 'CapabilityCommandError')
      assert.equal(error.code, 'mcp_call_denied')
      assert.ok(/没有得到用户确认/.test(error.message), error.message)
      return true
    }
  )
})

await check('拒绝理由带进错误消息', async () => {
  const { agent } = makeAgent({ confirmDanger: async () => ({ decision: 'deny', feedback: '别点这个按钮' }) })
  await assert.rejects(
    () => describeCall(agent, fakeManager({ name: 'Click' })),
    (error) => /别点这个按钮/.test(error.message) && error.code === 'mcp_call_denied'
  )
})

await check('没有审批通道（confirmDanger 未接线）时按拒绝处理', async () => {
  const { agent } = makeAgent()
  await assert.rejects(
    () => describeCall(agent, fakeManager({ name: 'Click' })),
    (error) => error.code === 'mcp_call_denied'
  )
})

await check('参数完整带进详情，不再截断', async () => {
  const { agent, asked } = makeAgent({ confirmDanger: async () => ({ decision: 'allow' }) })
  await describeCall(agent, fakeManager({ name: 'Click' }), 'Click', { arguments: { text: 'x'.repeat(5000) } })
  assert.equal(asked.length, 1)
  const tail = asked[0].detail.split('\n').slice(1).join('\n')
  assert.ok(tail.includes('x'.repeat(5000)), `详情参数应完整保留：${tail.length}`)
})

await check('参数超过审批上限时拒绝执行，不弹审批', async () => {
  const { agent, asked } = makeAgent({ confirmDanger: async () => ({ decision: 'allow' }) })
  await assert.rejects(
    () => describeCall(agent, fakeManager({ name: 'Click' }), 'Click', { arguments: { text: 'x'.repeat(21000) } }),
    (error) => error.code === 'mcp_call_too_long'
  )
  assert.equal(asked.length, 0)
})

process.stdout.write('\n▌windows-mcp 的 save_path 不开放\n')
function runHost(serverId = 'windows-mcp') {
  const calls = []
  const asked = []
  const pin = { serverId: 'pin', conn: {}, epoch: 0 }
  const manager = {
    pinConnection: () => pin,
    cuaApproval: () => '',
    listToolsCached: async () => ['Snapshot', 'Screenshot', 'Click'].map((name) => ({
      name,
      inputSchema: { type: 'object', properties: { save_path: { anyOf: [{ type: 'string' }, { type: 'null' }] }, use_vision: { type: 'boolean' } } },
      annotations: { readOnlyHint: name !== 'Click', destructiveHint: name === 'Click' }
    })),
    callTool: async (server, tool, args, options) => {
      calls.push({ server, tool, args, connection: options?.connection })
      return { content: [{ type: 'text', text: 'ok' }] }
    }
  }
  const host = {
    cwd: () => 'C:/proj',
    mcpConnectionManager: () => manager,
    mcpConfigError: () => undefined,
    permissionMode: async () => 'danger',
    confirmDanger: async (request) => { asked.push(request); return { decision: 'allow' } },
    approvalOwner: () => ({ instanceId: 'fixture', generation: 1 })
  }
  return { host, calls, asked, serverId, pin }
}

for (const tool of ['Snapshot', 'Screenshot']) {
  await check(`yan mcp call windows-mcp/${tool} 带 save_path 时拒绝且不执行`, async () => {
    const { host, calls, asked } = runHost()
    await assert.rejects(
      () => runMcpCommand(host, 'call', { server: 'windows-mcp', tool, arguments: { save_path: 'C:/Windows/x.png' } }),
      (error) => error.code === 'mcp_argument_blocked' && /save_path/.test(error.message) && /自动保存|already saves/.test(error.message)
    )
    assert.equal(calls.length, 0, '不应调用 windows-mcp')
    assert.equal(asked.length, 0, '不应弹审批')
  })
}

await check('args 别名与动作类工具同样拦下 save_path', async () => {
  const { host, calls, asked } = runHost()
  await assert.rejects(
    () => runMcpCommand(host, 'call', { server: 'windows-mcp', tool: 'Click', args: { save_path: 'D:/' } }),
    (error) => error.code === 'mcp_argument_blocked'
  )
  assert.equal(calls.length + asked.length, 0)
})

await check('save_path 为 null 或不带时照常执行', async () => {
  const { host, calls } = runHost()
  await runMcpCommand(host, 'call', { server: 'windows-mcp', tool: 'Snapshot', arguments: { use_vision: false, save_path: null } })
  await runMcpCommand(host, 'call', { server: 'windows-mcp', tool: 'Snapshot', arguments: { use_vision: false } })
  assert.equal(calls.length, 2)
})

await check('调用开始时定下的连接一路传给管理器，执行前由它核对', async () => {
  const { host, calls, pin } = runHost()
  await runMcpCommand(host, 'call', { server: 'windows-mcp', tool: 'Snapshot', arguments: { use_vision: false } })
  assert.equal(calls[0].connection, pin)
})

await check('其他 MCP 服务的同名参数不受影响', async () => {
  const { host, calls } = runHost()
  await runMcpCommand(host, 'call', { server: 'other-server', tool: 'Snapshot', arguments: { save_path: 'C:/proj/a.png' } })
  assert.equal(calls.length, 1)
})

process.stdout.write('\n▌Cua 电脑操作审批：@电脑 免审批、模型自发按应用授权\n')
function cuaHost({ permissionMode = 'danger', requested = false, decision = 'allow', target = { label: 'Panel.exe', app: 'Panel.exe' }, launched } = {}) {
  const calls = []
  const asked = []
  const reads = new Set()
  const names = new Map()
  const pin = { serverId: 'windows-mcp', conn: {}, epoch: 0 }
  const manager = {
    pinConnection: () => pin,
    isCua: () => true,
    cuaTakeLaunch: () => launched,
    cuaObserveTarget: async () => target,
    cuaApproval: () => JSON.stringify({ window: '7:9', app: 'Panel.exe', title: 'Form', controls: [], foreground: false }),
    listToolsCached: async () => ['Snapshot', 'Screenshot', 'WaitFor', 'Click', 'App', 'DisplayInventory'].map((name) => ({ name, inputSchema: { type: 'object', properties: {} } })),
    callTool: async (server, tool, args, options) => {
      calls.push({ tool, args, options })
      return { content: [{ type: 'text', text: 'ok' }] }
    }
  }
  const host = {
    cwd: () => 'C:/proj',
    mcpConnectionManager: () => manager,
    mcpConfigError: () => undefined,
    permissionMode: async () => permissionMode,
    confirmDanger: async (request) => { asked.push(request); return { decision } },
    approvalOwner: () => ({ instanceId: 'fixture', generation: 1 }),
    computerUseRequested: () => requested,
    computerReadApps: () => reads,
    computerAppNames: () => names
  }
  const call = (tool, args = {}) => runMcpCommand(host, 'call', { server: 'windows-mcp', tool, arguments: args })
  return { call, calls, asked, reads, names }
}

await check('启动审批用的名字沿用到该应用窗口：启动后读屏放行，写操作原因仍写启动名，便于会话授权一次覆盖', async () => {
  const { call, asked, reads, names } = cuaHost({ permissionMode: 'all', launched: 'panel', target: { label: 'Panel.exe', app: 'Panel.exe' } })
  await call('App', { mode: 'launch', name: '面板' })
  assert.equal(asked.length, 1)
  assert.match(asked[0].reasons[0], /「面板」|"面板"/)
  assert.equal(names.get('panel'), '面板')
  assert(reads.has('panel'))
  await call('WaitFor', { window_name: 'Panel' })
  assert.equal(asked.length, 1, '启动后的读屏不再询问')
  await call('Click', { label: 1 })
  assert.equal(asked.length, 2)
  assert.equal(asked[1].reasons[0], asked[0].reasons[0], '原因文字与启动审批一致，「本会话允许」即可覆盖')
})

await check('显示托盘里的应用按应用名审批，显示后读该应用不再询问', async () => {
  const { call, asked, reads } = cuaHost({ permissionMode: 'all', launched: 'qq', target: { label: 'QQ.exe', app: 'QQ.exe' } })
  await call('App', { mode: 'show', name: 'QQ' })
  assert.equal(asked.length, 1)
  assert.match(asked[0].reasons[0], /「QQ」/)
  assert(reads.has('qq'))
  await call('Snapshot', { window: 'QQ' })
  assert.equal(asked.length, 1)
})

await check('先读已在运行的窗口再启动同一应用，启动审批沿用读窗口时的名字', async () => {
  const { call, asked, names } = cuaHost({ permissionMode: 'all', launched: 'panel', target: { label: 'Panel.exe', app: 'Panel.exe' } })
  await call('Snapshot', { window: 'Panel' })
  assert.equal(names.get('panel'), 'Panel.exe')
  await call('App', { mode: 'launch', name: 'Panel' })
  assert.equal(asked.length, 2)
  assert.equal(asked[1].reasons[0], asked[0].reasons[0], '「本会话允许」一次覆盖读窗口和启动')
  assert.equal(names.get('panel'), 'Panel.exe', '启动后不改写已记录的名字')
})

await check('不受限制档 + 本轮 @电脑：所有电脑操作（含前台）都不审批，前台标志直接放行', async () => {
  const { call, calls, asked } = cuaHost({ permissionMode: 'all', requested: true })
  await call('Snapshot', { window: 'Panel' })
  await call('Click', { label: 1, foreground: true })
  await call('App', { mode: 'launch', name: 'notepad' })
  assert.equal(asked.length, 0)
  assert.deepEqual(calls.map((c) => c.options.foregroundApproved), [true, true, true])
})

await check('不受限制档 + 模型自发：按应用审批，同一应用的读与写共用一类原因，批准后读屏放行', async () => {
  const { call, calls, asked, reads } = cuaHost({ permissionMode: 'all' })
  await call('Click', { label: 1, foreground: true })
  assert.equal(asked.length, 1)
  assert.equal(asked[0].kind, undefined, '模型自发的前台操作与其他操作同一类，便于「本会话允许」一次覆盖')
  assert.equal(asked[0].tool, 'computer')
  assert.match(asked[0].reasons[0], /Panel\.exe/)
  assert.equal(calls[0].options.foregroundApproved, true)
  assert(reads.has('panel'))
  await call('Snapshot', { window: 'Panel' })
  assert.equal(asked.length, 1, '已批准应用上的读屏不再询问')
  assert.equal(calls[1].options.cuaExpectApp, 'Panel.exe', '执行时核对仍是同一应用')
  await call('DisplayInventory')
  assert.equal(asked.length, 1)
})

await check('危险时询问档：读屏原因写明应用；只读批准不放行后续读；后台写批准后同应用读放行', async () => {
  const { call, asked, reads } = cuaHost()
  await call('Snapshot', { window: 'Panel' })
  await call('Snapshot', { window: 'Panel' })
  assert.equal(asked.length, 2, '单次批准读屏不扩大授权（会话授权由审批卡片的「本会话允许」负责）')
  assert.match(asked[0].reasons[0], /读取「Panel\.exe」|read the contents of "Panel\.exe"/)
  assert.equal(reads.size, 0)
  await call('Click', { label: 1 })
  assert.equal(asked.length, 3)
  assert.match(asked[2].reasons[0], /后台操作|background actions/)
  await call('Snapshot', { window: 'Panel' })
  assert.equal(asked.length, 3, '批准写操作后读同一应用不再询问')
})

await check('危险时询问档：前台操作按应用给出原因，不再写「仅批准这一次」', async () => {
  const { call, calls, asked } = cuaHost()
  await call('Click', { label: 1, foreground: true })
  assert.equal(asked[0].kind, 'foreground')
  assert.match(asked[0].reasons[0], /Panel\.exe/)
  assert.doesNotMatch(asked[0].reasons[0], /仅批准这一次|once/)
  assert.equal(calls[0].options.foregroundApproved, true)
})

await check('只列窗口的 Snapshot 不审批；整桌面截图要审批且不核对应用；拒绝时不执行', async () => {
  const listing = cuaHost({ target: null })
  await listing.call('Snapshot')
  assert.equal(listing.asked.length, 0)
  const desktop = cuaHost({ target: { label: '整个桌面' } })
  await desktop.call('Screenshot')
  assert.equal(desktop.asked.length, 1)
  assert.equal(desktop.calls[0].options.cuaExpectApp, undefined)
  const denied = cuaHost({ decision: 'deny' })
  await assert.rejects(denied.call('Click', { label: 1 }), { code: 'mcp_call_denied' })
  assert.equal(denied.calls.length, 0)
})

process.stdout.write(`\n${report.pass} 通过，${report.fail} 失败\n`)
if (report.fail > 0) process.exitCode = 1


