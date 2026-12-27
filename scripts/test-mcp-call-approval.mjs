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
await writeFile(entry, `export { confirmComputerCall } from '${sourceOf('../src/main/agent-commands/computer-approval.ts')}'
export { sessionGrantKey } from '${sourceOf('../src/main/approval-session-grants.ts')}'
export { AgentController } from '${sourceOf('../src/main/agent.ts')}'
export { confirmMcpCall, runMcpCommand } from '${sourceOf('../src/main/agent-commands/mcp-command.ts')}'`)
const { AgentController, confirmMcpCall, runMcpCommand, confirmComputerCall, sessionGrantKey } = await importTestOutput({
  entryPoints: [entry],
  outfile,
  logLevel: 'warning',
  external: ['@modelcontextprotocol/*'],
  plugins: [agentElectronStub]
})

await check('同一会话启动不同路径的同名程序，不能复用启动审批', async () => {
  for (const mode of ['danger', 'all']) {
    const keys = []
    const host = {
      permissionMode: async () => mode, cwd: () => 'C:/project', approvalOwner: () => undefined,
      computerAppNames: () => new Map([['editor', 'Editor']]),
      confirmDanger: async request => {
        keys.push(sessionGrantKey({ ...request, kind: 'danger' }))
        return { decision: 'allow' }
      }
    }
    for (const executable of ['C:/a/editor.exe', 'C:/b/editor.exe', 'C:/a/editor.exe']) {
      await confirmComputerCall(host, {}, undefined, 'App', { mode: 'launch_executable', executable })
    }
    assert.ok(keys[0] && keys[1])
    assert.notEqual(keys[0], keys[1])
    assert.equal(keys[0], keys[2])
  }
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
  agent.turn = { tools: { approval() {} } }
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
await check('「只拦危险操作」和「全部放开」两档不问，直接放行', async () => {
  for (const permissionMode of ['all', 'open']) {
    const { agent, asked } = makeAgent({ permissionMode })
    await describeCall(agent, fakeManager({ name: 'Click' }))
    assert.equal(asked.length, 0, `permissionMode=${permissionMode} 不应弹审批`)
  }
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

await check('兼容入口的只读读屏工具不审批，带破坏性标记仍审批', async () => {
  for (const permissionMode of ['danger', 'all']) {
    const { agent, asked } = makeAgent({ permissionMode, confirmDanger: async () => ({ decision: 'allow' }) })
    for (const name of ['Snapshot', 'Screenshot', 'WaitFor']) {
      assert.equal(await describeCall(agent, fakeManager({ name, annotations: { readOnlyHint: true } }), name, { arguments: {} }), false)
    }
    assert.equal(asked.length, 0)
  }
  const { agent } = makeAgent({ confirmDanger: async () => ({ decision: 'deny' }) })
  await assert.rejects(describeCall(agent, fakeManager({ name: 'Snapshot', annotations: { readOnlyHint: true, destructiveHint: true } }), 'Snapshot', {}),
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
    computerAppNames: () => names
  }
  const call = (tool, args = {}) => runMcpCommand(host, 'call', { server: 'windows-mcp', tool, arguments: args })
  return { call, calls, asked, names }
}

await check('启动审批用的名字沿用到该应用窗口：启动后读屏放行，写操作原因仍写启动名，便于会话授权一次覆盖', async () => {
  const { call, asked, names } = cuaHost({ permissionMode: 'all', launched: 'panel', target: { label: 'Panel.exe', app: 'Panel.exe' } })
  await call('App', { mode: 'launch', name: '面板' })
  assert.equal(asked.length, 1)
  assert.match(asked[0].reasons[0], /「面板」|"面板"/)
  assert.equal(names.get('panel'), '面板')
  await call('WaitFor', { window_name: 'Panel' })
  assert.equal(asked.length, 1, '启动后的读屏不再询问')
  await call('Click', { label: 1 })
  assert.equal(asked.length, 2)
  assert.equal(asked[1].reasons[0], asked[0].reasons[0], '原因文字与启动审批一致，「本会话允许」即可覆盖')
})

await check('显示托盘里的应用按应用名审批，显示后读该应用不再询问', async () => {
  const { call, asked } = cuaHost({ permissionMode: 'all', launched: 'qq', target: { label: 'QQ.exe', app: 'QQ.exe' } })
  await call('App', { mode: 'show', name: 'QQ' })
  assert.equal(asked.length, 1)
  assert.match(asked[0].reasons[0], /「QQ」/)
  await call('Snapshot', { window: 'QQ' })
  assert.equal(asked.length, 1)
})

await check('只读观察不会预先登记控制授权的应用名', async () => {
  const { call, asked, names } = cuaHost({ permissionMode: 'all', launched: 'panel' })
  await call('Snapshot', { window: 'Panel' })
  assert.equal(names.size, 0)
  await call('App', { mode: 'launch', name: 'Panel' })
  assert.equal(asked.length, 1)
  assert.equal(names.get('panel'), 'Panel')
})

await check('只拦危险操作档 + 本轮 @电脑、全部放开档模型自发：所有电脑操作（含前台）都不审批，前台标志直接放行', async () => {
  for (const options of [{ permissionMode: 'all', requested: true }, { permissionMode: 'open' }]) {
    const { call, calls, asked } = cuaHost(options)
    await call('Snapshot', { window: 'Panel' })
    await call('Click', { label: 1, foreground: true })
    await call('App', { mode: 'launch', name: 'notepad' })
    assert.equal(asked.length, 0)
    assert.deepEqual(calls.map((c) => c.options.foregroundApproved), [true, true, true])
  }
})

await check('只拦危险操作档 + 模型自发：前台操作按应用审批，读屏不审批', async () => {
  const { call, calls, asked } = cuaHost({ permissionMode: 'all' })
  await call('Click', { label: 1, foreground: true })
  assert.equal(asked.length, 1)
  assert.equal(asked[0].kind, undefined, '模型自发的前台操作与其他操作同一类，便于「本会话允许」一次覆盖')
  assert.equal(asked[0].tool, 'computer')
  assert.match(asked[0].reasons[0], /Panel\.exe/)
  assert.equal(calls[0].options.foregroundApproved, true)
  await call('Snapshot', { window: 'Panel' })
  assert.equal(asked.length, 1, '已批准应用上的读屏不再询问')
  assert.equal(calls[1].options.cuaExpectApp, 'Panel.exe', '执行时核对仍是同一应用')
  await call('DisplayInventory')
  assert.equal(asked.length, 1)
})

await check('两档均可只读查看窗口，不授予后台或前台控制权', async () => {
  for (const permissionMode of ['danger', 'all']) {
    const { call, calls, asked } = cuaHost({ permissionMode, decision: 'deny' })
    await call('Snapshot', { window: 'Panel', use_vision: true })
    await call('Screenshot', { window: 'Panel' })
    await call('WaitFor', { window_name: 'Panel' })
    assert.equal(asked.length, 0)
    assert(calls.every(({ options }) => options.cuaExpectApp === 'Panel.exe' && !options.foregroundApproved))
    await assert.rejects(call('Click', { label: 1 }), { code: 'mcp_call_denied' })
    assert.equal(asked.length, 1)
    if (permissionMode === 'danger') assert.match(asked[0].reasons[0], /后台操作|background actions/)
    assert.equal(calls.length, 3)
  }
})

await check('危险时询问档：前台操作按应用给出原因，不再写「仅批准这一次」', async () => {
  const { call, calls, asked } = cuaHost()
  await call('Click', { label: 1, foreground: true })
  assert.equal(asked[0].kind, 'foreground')
  assert.match(asked[0].reasons[0], /Panel\.exe/)
  assert.doesNotMatch(asked[0].reasons[0], /仅批准这一次|once/)
  assert.equal(calls[0].options.foregroundApproved, true)
})

await check('只列窗口的 Snapshot 不审批；整桌面截图免审批且不核对应用；拒绝时不执行', async () => {
  const listing = cuaHost({ target: null })
  await listing.call('Snapshot')
  assert.equal(listing.asked.length, 0)
  const desktop = cuaHost({ target: { label: '整个桌面' } })
  await desktop.call('Screenshot')
  assert.equal(desktop.asked.length, 0)
  assert.equal(desktop.calls[0].options.cuaExpectApp, undefined)
  const denied = cuaHost({ decision: 'deny' })
  await assert.rejects(denied.call('Click', { label: 1 }), { code: 'mcp_call_denied' })
  assert.equal(denied.calls.length, 0)
})

process.stdout.write(`\n${report.pass} 通过，${report.fail} 失败\n`)
if (report.fail > 0) process.exitCode = 1


