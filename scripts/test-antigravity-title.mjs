import { runSuite } from './lib/test-suite.mjs'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { agentTestBuildOptions } from './lib/agent-test-bundle.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const root = await mkdtemp(join(tmpdir(), 'inkstone-title-test-'))
  const bin = join(root, 'agy', 'bin')
  const fixture = resolve('debug/lib/fake-antigravity.mjs')
  const launches = []
  const requests = []
  let ctl
  const waitFor = async (pred) => {
    for (let n = 0; n < 250; n++) {
      if (pred()) return
      await delay(20)
    }
    throw new Error('Timed out waiting for title fixture')
  }
  try {
    process.env.YAN_DATA_DIR = join(root, 'data')
    process.env.LOCALAPPDATA = root
    await mkdir(bin, { recursive: true })
    await writeFile(join(bin, 'agy.exe'), '')
    globalThis.spawnTitleFixture = (_file, args, options) => {
      launches.push({ args, cwd: options.cwd })
      const child = spawn(process.execPath, [fixture], { cwd: options.cwd, windowsHide: true, env: { ...options.env, TMPDIR: root, TEMP: root, TMP: root } })
      const send = child.stdin.write.bind(child.stdin)
      child.stdin.write = (data, ...rest) => {
        requests.push(JSON.parse(data))
        return send(data, ...rest)
      }
      return child
    }
    const api = await compile(null, {
      ...agentTestBuildOptions,
      stdin: { resolveDir: process.cwd(), contents: `
        export * from './src/main/title.ts'
        export { AgentController } from './src/main/agent.ts'
        export { saveAntigravityPreference } from './src/main/antigravity-preferences.ts'
      ` },
      plugins: [...agentTestBuildOptions.plugins, {
        name: 'title-fixture-only', setup(b) {
          b.onResolve({ filter: /^node:child_process$/ }, ({ importer }) => {
            if (importer.endsWith('antigravity.ts')) return { path: 'fixture', namespace: 'title' }
          })
          b.onLoad({ filter: /.*/, namespace: 'title' }, () => ({ contents: 'export const spawn = globalThis.spawnTitleFixture' }))
        }
      }]
    })
    const opts = { cwd: root, model: 'antigravity/pro', samples: ['把 pi fork 更新到最新的 pi'], sessionId: 'agy-title', timeoutMs: 5000, piBin: join(root, 'missing-pi') }
    const title = await api.generateTitle({ ...opts, instructions: '用简体中文' })
    ok(title?.title === 'pro/plan 中文 Pi', '选中原 agy 模型、强制 Plan、遵循自定义指令并清洗分块输出', JSON.stringify(title))
    const created = requests.find(r => r.method === 'session/new')?.params
    ok(launches[0].args.includes('--sandbox') && launches[0].args.includes('--include-default-customizations=false') &&
      created.cwd === launches[0].cwd && created.cwd !== root && !created.mcpServers.length && !existsSync(created.cwd), '独立空目录、无宿主 MCP、关闭后清理')
    ok(requests.filter(r => r.method === 'session/prompt').length === 1 && requests.some(r => r.method === 'session/close'), '独立会话只请求一次，完成后关闭')
    ok((await api.generateTitle(opts))?.fromCache && launches.length === 1, '命中自动标题缓存不重复调用')
    await api.setManualTitle('manual', '用户标题')
    ok((await api.generateTitle({ ...opts, sessionId: 'manual' }))?.title === '用户标题' && launches.length === 1, '不覆盖手动标题')
    ok((await api.generateTitle({ ...opts, samples: ['你好'], sessionId: 'hello' }))?.noTopic && launches.length === 1, '寒暄不消耗模型请求')
    const none = await api.generateTitle({ ...opts, sessionId: 'none', samples: ['没有话题'] })
    ok(none?.noTopic && !(await api.cachedTitles()).none, '无话题不保存标题')
    await api.saveAntigravityPreference('offline', { model: { id: 'pro', name: 'Pro' } })
    const offline = await api.generateTitle({ ...opts, sessionId: 'offline', model: undefined, force: true })
    ok(offline?.title === 'pro/plan 更新 Pi', '非活动会话重新生成也使用保存的 agy 模型')
    const blocked = await api.generateTitle({ ...opts, sessionId: 'blocked', samples: ['请求权限'] })
    ok(!blocked && requests.some(r => r.id === 'title-permission' && r.result?.outcome?.outcome === 'cancelled'), '标题进程不批准工具请求')
    const timeout = await api.generateTitle({ ...opts, sessionId: 'timeout', samples: ['等待超时'], timeoutMs: 500 })
    ok(!timeout && !existsSync(launches.at(-1).cwd), '超时不缓存结果并清理临时目录')

    const pushed = []
    ctl = new api.AgentController({ cwd: root, push: event => pushed.push(event) })
    const sessionId = 'agy-integration'
    const model = { id: 'pro', provider: 'antigravity', name: 'Pro' }
    ctl.state = { sessionId, model, cwd: root, autoCompactionEnabled: false }
    ctl.refreshState = ctl.refreshStats = async () => {}
    const names = []
    ctl.rpc = { command: async (cmd, payload) => {
      if (cmd === 'set_session_name') names.push(payload.name)
      return { success: true, data: { sessionId } }
    } }
    const mainPrompts = []
    const session = { clearTools() {}, async close() {}, prompt: async (message) => {
      mainPrompts.push(message)
      session.onEvent({ type: 'title', title: 'Updating Pi Fork To Latest Pi' })
      session.onEvent({ type: 'text', text: '主会话回复' })
      return 'end_turn'
    } }
    const connection = ctl.acp.connection = { sessionId, model, session, hasContext: true }
    const native = { appendAntigravityTurn: async () => ({ userId: 'u', assistantId: 'a' }) }
    const startCount = launches.length
    ctl.acp.startTurn({ connection, session, native, owner: ctl.asyncOwner(), userText: opts.samples[0], prompt: '主会话专用上下文' })
    await ctl.acp.turn.done
    await waitFor(() => pushed.some(e => e.ch === 'session-title'))
    ok(names.length === 1 && names[0] === 'pro/plan 更新 Pi' && !(await api.manualTitleOf(sessionId)), '无视 ACP 自动英文标题，只持久化独立生成的自动标题')
    const prompt = requests.findLast(r => r.method === 'session/prompt').params.prompt[0].text
    ok(mainPrompts.length === 1 && launches.length === startCount + 1 && prompt.includes(opts.samples[0]) && !prompt.includes('主会话专用上下文'), '标题仅使用用户样本，不复制主会话提示或向主会话追加消息')
    const beforeRename = launches.length
    ctl.state.sessionId = connection.sessionId = 'rename-during-title'
    const pending = ctl.maybeGenerateTitle({ prompt: { text: '修复审批' } })
    await waitFor(() => launches.length > beforeRename)
    await api.setManualTitle('rename-during-title', '我指定的标题')
    await pending
    ok(names.length === 1 && !(await api.cachedTitles())['rename-during-title'], '生成期间手动改名不被覆盖')
    ctl.state.sessionId = connection.sessionId = 'switch-during-title'
    const switching = ctl.maybeGenerateTitle({ prompt: { text: '修复审批' } })
    await waitFor(() => launches.length > beforeRename + 1)
    ctl.state = { ...ctl.state, sessionId: 'another-session' }
    await switching
    ok(names.length === 1 && pushed.filter(e => e.ch === 'session-title').length === 1, '迟到的标题不写入切换后的会话')
  } finally {
    await ctl?.acp.close()
    delete globalThis.spawnTitleFixture
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  }
})
