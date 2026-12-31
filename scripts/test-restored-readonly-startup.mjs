import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import ts from 'typescript'

const source = readFileSync('src/main/index.ts', 'utf8')
const tree = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true)
const callsOf = (name) => {
  const found = []
  const visit = (node) => {
    if (ts.isCallExpression(node) && node.expression.getText(tree) === name) found.push(node)
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return found
}
const guarded = (node) => {
  for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (ts.isIfStatement(parent) && parent.thenStatement === child && parent.expression.getText(tree) === '!isRestoredReadonly()') return true
  }
  return false
}
const stoppedOnExit = (node) => ts.isCallExpression(node.parent) && node.parent.expression.getText(tree) === 'stopMaintenance.push'
for (const [name, label] of [
  ['startDataMaintenance', '数据维护（检查点清理、附件进回收站等）'], ['startSessionPurgeSweep', '回收站与会话旁路数据清理'],
  ['sweepCredentialFiles', '凭据扫描'], ['startDailyCredentialSweep', '每日凭据扫描'],
  ['sweepStaleTemps', '过期临时文件清扫'], ['moveLegacyState', '旧状态迁移']
]) {
  const calls = callsOf(name)
  assert.equal(calls.length, 1, `index.ts 里 ${name} 只启动一处，便于核对只读判断（实际 ${calls.length} 处）`)
  assert.ok(guarded(calls[0]), `只读恢复实例不启动${label}`)
  if (name.startsWith('start')) assert.ok(stoppedOnExit(calls[0]), `退出时停止${label}`)
}
assert.match(source, /async function runShutdown\(\): Promise<void> \{\s*shuttingDown = true\s*for \(const stop of stopMaintenance\.splice\(0\)\) stop\(\)/, '退出先停止周期维护，再执行清理步骤')
await mkdir('out/test', { recursive: true })
const root = await mkdtemp(resolve('out/test/restored-readonly-'))
try {
  const outfile = join(root, 'fixture.mjs')
  await build({
    stdin: {
      contents: [
        'export { AgentController } from "./src/main/agent"',
        'export { registerAgentIpc } from "./src/main/ipc/agent-ipc"',
        'export { RESTORED_READONLY_ENV, restoredReadonlyMessage } from "./src/main/restored-readonly"'
      ].join('\n'),
      resolveDir: process.cwd(),
      loader: 'ts'
    },
    outfile, bundle: true, platform: 'node', format: 'esm', packages: 'external', logLevel: 'silent',
    plugins: [{ name: 'electron-fixture', setup(builder) {
      builder.onResolve({ filter: /^\.\.\/protocol$/ }, args => args.importer.endsWith('agent-ipc.ts')
        ? { path: 'protocol', namespace: 'fixture-version' } : undefined)
      builder.onLoad({ filter: /.*/, namespace: 'fixture-version' }, () => ({ contents: `
        export const piInfo = async () => {
          if (process.env.YAN_RESTORED_READONLY === '1') throw new Error('unexpected version probe')
          return { bin: 'fixture-bin', version: '1.2.3', source: 'bundled', bundled: true, bundledAvailable: true }
        }
        export function resetPiVersionCache() {}
      ` }))
      builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'restored-fixture' }))
      builder.onResolve({ filter: /^@sentry\/electron(?:\/.*)?$/ }, () => ({ path: 'sentry', namespace: 'restored-sentry' }))
      builder.onLoad({ filter: /.*/, namespace: 'restored-sentry' }, () => ({ loader: 'js', contents: 'export const IPCMode = { Classic: 1, Protocol: 2 }; export function init() {}; export function captureException() {}; export function captureMessage() {}; export function addBreadcrumb() {}; export function setTag() {}; export function setUser() {}; export function withScope(fn) { fn?.({ setTag() {}, setContext() {}, setExtras() {}, addAttachment() {} }) }; export function getCurrentScope() { return { addAttachment() {} } }' }))
      builder.onLoad({ filter: /.*/, namespace: 'restored-fixture' }, () => ({ loader: 'js', contents: [
        'export const app = { getPath: () => process.env.YAN_DATA_DIR, getLocale: () => "zh-CN", isPackaged: false }',
        'export const shell = {}, dialog = {}, ipcMain = {}, safeStorage = {}, nativeImage = {}, session = {}',
        'export const BrowserWindow = class {}'
      ].join('\n') }))
    } }]
  })
  const { AgentController, registerAgentIpc, RESTORED_READONLY_ENV, restoredReadonlyMessage } = await import(pathToFileURL(outfile).href)
  const previous = process.env[RESTORED_READONLY_ENV]
  process.env[RESTORED_READONLY_ENV] = '1'
  try {
    const calls = { admission: 0, rpc: 0, messages: 0, push: 0, target: 0, compaction: 0 }
    const agent = Object.create(AgentController.prototype)
    agent.acp = {}
    agent.withExecutionAdmission = async () => { calls.admission++; return { ok: true } }
    agent.rpc = { command: async () => { calls.rpc++; return { success: true } } }
    agent.items = { appendMessage: () => { calls.messages++ } }
    agent.push = () => { calls.push++ }
    agent.listModels = async () => [{ id: 'fixture-model' }]
    const handlers = new Map()
    let registry
    registerAgentIpc({ handle: (ch, handler) => handlers.set(ch, handler) }, {
      runners: () => { calls.target++; return registry },
      normalizeExpectedRuntime: () => null,
      agentStatus: () => ({ fixture: true }),
      ac: () => agent,
      syncCompactionLines: async () => { calls.compaction++ }
    })
    const blocked = { ok: false, error: restoredReadonlyMessage() }
    assert.deepEqual(await agent.runBash('fixture-command'), blocked)
    const queue = { steering: [], followUp: [{ text: 'fixture-message' }] }
    for (const [method, arg] of [
      ['steer', 'fixture-message'], ['followUp', 'fixture-message'], ['steerIntoUserRun', 'fixture-message'],
      ['steerQueued', 'fixture-id'], ['removeQueued', 'fixture-id'], ['editQueue', { op: 'fixture' }],
      ['rewriteQueue', queue], ['planQueue', () => ({ next: queue })], ['restoreQueueSnapshot', queue]
    ]) assert.deepEqual(await agent[method](arg), blocked, method)
    for (const [channel, args] of [
      ['yan:runBash', ['fixture-command']],
      ['yan:send', ['fixture-message']],
      ['yan:steerQueued', ['fixture-id']],
      ['yan:removeQueued', ['fixture-id']],
      ['yan:queueEdit', [{ op: 'fixture' }]],
      ['yan:queueEdit', [{ steering: [], followUp: [] }]],
      ['yan:respondUi', [{ id: 'fixture-approval' }]],
      ['yan:setModel', ['fixture-provider', 'fixture-model']],
      ['yan:start', []],
      ['yan:redetectPi', []]
    ]) assert.deepEqual(await handlers.get(channel)(...args), blocked, channel)
    const readonlyInfo = await handlers.get('yan:piInfo')()
    assert.deepEqual(readonlyInfo, { bin: '', error: restoredReadonlyMessage() })
    assert.deepEqual(await handlers.get('yan:agentStatus')(), { fixture: true })
    assert.deepEqual(await handlers.get('yan:listModels')(), [{ id: 'fixture-model' }])
    assert.deepEqual(calls, { admission: 0, rpc: 0, messages: 0, push: 0, target: 0, compaction: 0 })
    registry = { activeRunner: () => ({ id: 'fixture' }), guardExecute: () => ({ ok: true }), agentOf: () => agent }
    process.env[RESTORED_READONLY_ENV] = '0'
    assert.deepEqual(await handlers.get('yan:runBash')('fixture-command'), { ok: true })
    assert.equal(calls.admission, 1)
    const owner = { runId: 'r1', sessionId: 'A', generation: 3 }
    agent.getState = () => ({ sessionId: 'A' })
    registry = { statuses: () => [owner], agentOf: id => id === 'r1' ? agent : null }
    let running = true
    const abort = async expected => {
      try { return await handlers.get('yan:abortBash')(expected) }
      catch (error) { return { ok: false, error: error.message } }
    }
    const missed = []
    for (const fault of ['stale', 'refused', 'rejected', 'offline']) {
      agent.rpc = fault === 'offline' ? null : { command: async () => {
        if (fault === 'rejected') throw new Error('fixture disconnected')
        if (fault === 'refused') return { success: false, error: 'fixture refused' }
        running = false
        return { success: true }
      } }
      const result = await abort(fault === 'stale' ? { ...owner, generation: 2 } : owner)
      assert.ok(running, '过期目标不能中止当前命令')
      if (result?.ok !== false || !result.error) missed.push({ fault, result: String(result) })
    }
    assert.deepEqual(missed, [], '未能中止的命令必须向调用者报告失败')
    // 只加载主进程的偏好分发逻辑，不运行 Electron 启动过程。
    const dispatch = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'applyToAllAgents')
    const { outputText } = ts.transpileModule(dispatch.getText(tree), { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
    const setRetry = async (background) => {
      const notices = []
      const active = { enabled: false, async setAutoRetry(on) { this.enabled = on; return { ok: true } } }
      const ac = () => active
      const runners = { agents: () => [active, background] }
      const push = event => notices.push(event)
      const applyToAllAgents = new Function('ac', 'runners', 'push', outputText + '\nreturn applyToAllAgents')(ac, runners, push)
      const ipc = new Map()
      registerAgentIpc({ handle: (key, fn) => ipc.set(key, fn) }, { ac, runners: () => runners, applyToAllAgents, push })
      const response = await ipc.get('yan:setAutoRetry')(true)
      return { response, notices, foreground: active.enabled }
    }
    const healthy = { enabled: false, async setAutoRetry(on) { this.enabled = on; return { ok: true } } }
    const success = await setRetry(healthy)
    assert.ok(success.foreground && healthy.enabled && success.response.ok, '正常窗口的前后台会话都启用自动重试')
    const unreported = []
    for (const reject of [false, true]) {
      const offline = { enabled: false, async setAutoRetry() {
        if (reject) throw new Error('fixture offline')
        return { ok: false, error: 'fixture offline' }
      } }
      const partial = await setRetry(offline)
      assert.ok(partial.foreground && partial.response.ok, '保留前台成功状态')
      if (partial.response.backgroundFailures !== 1 || offline.enabled) unreported.push({ reject, partial })
    }
    assert.deepEqual(unreported, [], '后台未应用时，调用结果或通知应能区别于全部成功')
    const info = await handlers.get('yan:piInfo')()
    assert.equal(info.version, '1.2.3')
    assert.equal(info.bin, 'fixture-bin')
  } finally {
    if (previous === undefined) delete process.env[RESTORED_READONLY_ENV]
    else process.env[RESTORED_READONLY_ENV] = previous
  }
} finally {
  await rm(root, { recursive: true, force: true })
}

console.log('restored-readonly-startup: 全部通过')
