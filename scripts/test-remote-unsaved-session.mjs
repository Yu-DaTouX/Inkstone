import './lib/test-isolate.mjs'
import { importTestOutput } from './lib/test-bundle.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { remoteHostElectronStub } from './lib/electron-test-fixtures.mjs'

const root = await mkdtemp(join(tmpdir(), 'inkstone-remote-unsaved-'))
const badgeSlots = ['a', 'b', 'c'].map((id, i) => 'openai-codex-' + (i + 1) + '-' + id.repeat(24))
const sessionsDir = join(root, 'sessions')
await mkdir(sessionsDir, { recursive: true })

process.env.YAN_DATA_DIR = join(root, 'yan')
process.env.YAN_PI_DIR = join(root, 'pi')
process.env.YAN_SESSIONS_DIR = sessionsDir
process.env.YAN_USER_DATA = join(root, 'electron')
await mkdir(join(root, 'yan'), { recursive: true })
await writeFile(join(root, 'yan', 'desktop.json'), JSON.stringify({
  codexBadges: Object.fromEntries(badgeSlots.map(id => [id, { text: 'AB', color: 'blue', key: 'chatgpt:secret', email: 'fake@example.test' }])),
  fastMode: true, sessionSpeeds: { other: 'ultrafast' },
  lastMainModel: { provider: 'p', id: 'f' },
  modelFavorites: [{ provider: 'openai-codex', id: 'star' }, { provider: badgeSlots[1], id: 'star' }, { provider: 'p', id: 'f', name: 'F' }, { provider: 'p', id: 'gone' }, { provider: 'p', id: 'h' }],
  modelProviderOrder: ['not-configured', 'openai-codex', 'p', badgeSlots[0]],
  modelHidden: [{ provider: 'openai-codex', id: 'hide' }, { provider: 'p', id: 'h' }, { provider: 'p', id: 'm' }]
}), 'utf8')

try {
  const outfile = join(root, 'remote-host.mjs')
  const host = await importTestOutput({ entryPoints: ['src/main/remote-host.ts'], outfile, logLevel: 'silent', plugins: [remoteHostElectronStub({ imageIsEmpty: false })] })

  const sent = []
  const selections = []
  const speeds = []
  const agent = {
    setProviderConfig: async ({ fastMode }) => { speeds.push(fastMode); return { ok: true } },
    getState: () => ({ sessionId: 'pending-2', cwd: 'C:\\work\\fresh', model: { provider: 'p', id: 'm', name: 'M', input: ['text'] } }),
    noteUserMessage: () => () => {},
    send: async (text) => {
      sent.push(text)
      return { ok: true }
    },
    listModels: async () => [{ id: 'm', provider: 'p', name: 'M', input: ['text'] }, { id: 'h', provider: 'p', name: 'H' }, { id: 'f', provider: 'p', name: 'F', contextWindow: 128000, reasoning: true }],
    listThinkingLevels: async () => ['off'],
    live: null,
    getStreamingMessage: () => agent.live
  }
  const unsaved = {
    id: 'r1',
    runId: 'r1',
    sessionId: 'pending-2',
    projectId: 'p1',
    generation: 1,
    cwd: 'C:\\work\\fresh',
    running: false,
    waiting: false,
    failed: false,
    conn: 'ready',
    createdAt: 1,
    lastActiveAt: 2,
    isActive: false
  }

  const registry = {
    agents: () => [agent, { setProviderConfig: async () => { speeds.push('wrong-session') } }],
    admitExecute: () => ({ ok: true }),
    releaseExecute: () => {},
    blocksConcurrentRun: () => false,
    statuses: () => [unsaved],
    select: async (target) => {
      if (target.preview) return { ok: true, deferred: true, deferredReason: 'preview' }
      selections.push(target)
      return { ok: true, id: 'r1', runId: 'r1', sessionId: 'pending-2', generation: 1, via: 'hit' }
    },
    hasBusyCwd: () => false,
    runtimeOf: () => ({ generation: 1, sessionId: 'pending-2' }),
    agentOf: () => agent
  }

  let worktreeFails = false
  host.configureRemoteHost({
    win: () => null,
    remoteAccess: () => null,
    runners: () => registry,
    ac: () => agent,
    readHistoryWithArtifacts: async () => null,
    validateCwd: async (cwd) => ({ ok: true, cwd: String(cwd) }),
    rememberRunnerSession: async () => undefined,
    push: (msg) => { if (msg.ch === 'fast-mode') speeds.push(msg.payload) },
    pushRunners: () => undefined,
    pushRunnerSnapshot: async () => undefined,
    startAgent: async () => ({ ok: true }),
    projectIdForCwd: () => 'p1',
    openSessionWorktree: async (cwd) => (worktreeFails ? { ok: false, error: '不是 Git 仓库' } : { ok: true, cwd: `${cwd}-wt`, branch: 'yan/wt' }),
    sessionChains: { load: async () => undefined, chains: () => [], representativeOf: () => null }
  })

  const sentResult = await host.executeRemoteCommand({ action: 'send', sessionId: 'pending-2', text: '第一条消息' })
  assert.equal(sentResult.ok, true, '尚未落盘的新会话可以直接发送')
  assert.deepEqual(sent, ['第一条消息'], '消息送到该会话的运行实例')
  assert.equal(selections.length, 1, '按会话 id 选择运行实例')
  assert.equal(selections[0].sessionId, 'pending-2', '选择目标带上会话 id')
  assert.equal(selections[0].sessionFile, undefined, '没有落盘时不要传空的会话文件路径')
  assert.equal(sentResult.data.sessionId, 'pending-2', '回执带上会话 id')

  {
    const delivered = []
    const protectedRequests = [
      { id: 'native', method: 'select', purpose: 'approval', nativeConfirmation: 'trust', sensitive: true, options: ['允许', '取消'] },
      { id: 'confirm', method: 'confirm', purpose: 'approval' },
      { id: 'secret', method: 'input', form: [{ kind: 'secret', name: 'example' }] },
      { id: 'package', method: 'select', packageConsentIds: ['fixture'] }
    ]
    agent.pendingUiRequests = () => protectedRequests
    agent.answerUiRemotely = async id => { delivered.push(id); return { ok: true } }
    const cards = await host.remoteQuestions(true)
    const attempts = await Promise.all(protectedRequests.map(q => host.remoteAnswer(q.id, { value: '允许' }, true)))
    assert.deepEqual(attempts.map(r => r.status), [403, 403, 403, 403], '程序设备普通回答通道不能处理原生审批、确认、秘密或安装')
    assert.ok(cards.every(q => q.sensitive))
    assert.deepEqual(delivered, [])
    assert.ok(!(await host.remoteQuestions())[0].sensitive, '手机仍能处理原生选择题')
    assert.ok((await host.remoteAnswer('native', { value: '允许' })).ok)
    assert.deepEqual(delivered, ['native'])
    agent.pendingUiRequests = () => [{ id: 'extension', method: 'confirm', title: '排序', message: '按名称排序？' }]
    assert.equal((await host.remoteQuestions(true))[0].sensitive, false, '普通扩展确认不属于砚的审批')
    assert.ok((await host.remoteAnswer('extension', { confirmed: false }, true)).ok)
    assert.deepEqual(delivered, ['native', 'extension'])
    agent.pendingUiRequests = () => []
  }

  {
    const state = agent.getState
    const stop = taskId => host.executeRemoteCommand({ action: 'abort', runId: 'r1', taskId })
    let active
    let stops = 0
    agent.getState = () => ({ ...state(), ...active })
    agent.hasRunningBash = () => false
    agent.getPendingUiCount = () => active.questions ?? 0
    agent.abort = async () => { stops++; active = {}; return {} }
    for (const phase of [{ isAgentRunning: true }, { isCompacting: true }, { retry: { attempt: 1 } }, { questions: 1 }]) {
      active = { ...phase, taskId: 'current' }
      assert.equal((await stop('previous')).status, 409)
      assert.equal((await stop('current')).ok, true, JSON.stringify(phase))
      assert.equal((await stop()).status, 409, '重复停止不再调用 abort')
      assert.equal((await host.executeRemoteCommand({ action: 'send', sessionId: 'pending-2', text: '再发' })).ok, true)
    }
    assert.equal(stops, 4)

    active = { isCompacting: true }
    const compact = host.remoteRunnerStatus({ runId: 'r1', running: false, sessionId: 'pending-2', cwd: 'work' })
    assert.ok(compact.compacting && !compact.taskId)
    const delayed = { action: 'abort', runId: compact.runId, ...(compact.taskId ? { taskId: compact.taskId } : {}) }
    active = { isAgentRunning: true, taskId: 'B' }
    const result = await host.executeRemoteCommand(delayed)
    assert.deepEqual([result.status, stops], [409, 4], '独立压缩的旧停止请求不能中断同一实例的新任务 B')

    for (const phase of [{ isCompacting: true }, { retry: { attempt: 1 } }]) {
      active = phase
      assert.equal((await stop('previous')).status, 409)
      assert.equal((await stop()).ok, true, '旧手机可停止无任务号的压缩或重试')
    }
    assert.equal(stops, 6)
    assert.deepEqual(sent.slice(-4), Array(4).fill('再发'))
    agent.getState = state
    assert.equal((await host.executeRemoteCommand({ action: 'thinking', sessionId: 'pending-2', level: 'high' })).status, 400, '不支持的思考档位不写入')
  }

  {
    const send = agent.send
    let items
    agent.queueItems = () => items
    for (const [mode, lane, delivered] of [['followUp', 'followUp', 'queued'], ['steer', 'steering', 'steered']]) {
      for (const enqueued of [true, false]) {
        unsaved.running = !enqueued
        items = { steering: [], followUp: [] }
        agent.send = async (text, _images, requested) => {
          assert.equal(requested, mode)
          if (enqueued) items[lane].push({ id: 'q', text })
          return { ok: true }
        }
        const result = await host.executeRemoteCommand({ action: 'send', agent: 'fixture', sessionId: 'pending-2', mode, text: '相同内容' })
        assert.equal(result.data.delivered, enqueued ? delivered : 'started', '回合切换时以本次消息是否仍在队列为准')
      }
    }
    unsaved.running = false
    agent.send = send
    delete agent.queueItems
  }

  const missing = await host.executeRemoteCommand({ action: 'send', sessionId: 'nowhere', text: 'hi' })
  assert.equal(missing.status, 404, '既不落盘也没有运行实例时仍然 404')

  const selected = await host.executeRemoteCommand({ action: 'select', sessionId: 'pending-2' })
  assert.equal(selected.ok, true, '远程 select 也认未落盘的新会话')

  const models = await host.remoteModels('pending-2')
  assert.equal(models.ok, true, '未落盘会话也能读到该实例的模型列表')
  assert.equal(models.data.models[0].id, 'm', '模型列表来自该会话的运行实例')
  assert.deepEqual(models.data.models.map((model) => model.id), ['m', 'f'], '电脑端隐藏的模型不发给手机，正在用的除外')
  assert.deepEqual(models.data.favorites, [{ provider: 'p', id: 'f' }], '收藏随模型列表同步，只留仍可选的模型')

  assert.deepEqual(models.data.providerOrder, ['p'], '只传可见服务商的顺序')
  assert.equal(models.data.models[1].contextWindow, 128000)
  assert.equal(models.data.models[1].reasoning, true)

  const originalState = agent.getState
  const model = { provider: 'openai-codex', id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra' }
  const speed = (speed, modelId = model.id) => host.executeRemoteCommand({
    action: 'speed', sessionId: 'pending-2', provider: model.provider, modelId, speed
  })
  assert.equal(models.data.speed, null)
  assert.equal((await speed('fast')).status, 409)
  agent.getState = () => ({ ...originalState(), model })
  assert.deepEqual((await host.remoteModels('pending-2')).data.speed, { value: 'standard', ultrafastSupported: false })
  assert.equal((await speed('fast', 'stale')).status, 409)
  assert.equal((await speed('ultrafast')).status, 409)
  assert.deepEqual(speeds, [])
  model.ultrafastSupported = true
  for (const [value, mode] of [['fast', true], ['ultrafast', 'ultrafast'], ['standard', false]]) {
    assert.equal((await speed(value)).ok, true)
    assert.deepEqual(speeds.splice(0), [mode, { sessionId: 'pending-2', fastMode: mode }])
    const settings = JSON.parse(await readFile(join(root, 'yan', 'desktop.json'), 'utf8'))
    assert.equal(settings.fastMode, undefined)
    assert.deepEqual(settings.sessionSpeeds, { other: 'ultrafast', ...(mode ? { 'pending-2': mode } : {}) })
    assert.equal((await host.remoteModels('pending-2')).data.speed.value, value)
  }
  {
    const { remoteAction, AGENT_ACTIONS } = await importTestOutput({ entryPoints: ['src/main/remote-actions.ts'], outfile: join(root, 'actions.mjs'), plugins: [remoteHostElectronStub()] })
    const { AgentController } = await importTestOutput({ entryPoints: ['src/main/agent.ts'], outfile: join(root, 'agent.mjs'), plugins: [remoteHostElectronStub()] })
    const cwd = unsaved.cwd
    const repo = join(root, 'repo')
    await mkdir(repo)
    const git = (...args) => execFileSync('git', args, { cwd: repo, windowsHide: true, encoding: 'utf8' }).trim()
    git('init', '-q', '-b', 'base')
    git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '--no-gpg-sign', '-qm', 'fixture')
    git('branch', 'topic')
    await writeFile(join(repo, 'untracked.txt'), 'fixture')
    unsaved.cwd = repo
    const branch = () => remoteAction('session.branch').run({ device: { agent: true }, handlers: { switchBranch: host.remoteSwitchBranch } }, { sessionId: 'pending-2', branch: 'topic' })
    unsaved.running = true
    assert.equal((await branch()).status, 409)
    unsaved.running = false
    assert.equal((await branch()).code, 'dirty_worktree')
    assert.equal(git('branch', '--show-current'), 'base')
    unsaved.cwd = cwd
    const spec = remoteAction('session.speed')
    assert.ok(AGENT_ACTIONS.has('session.speed'))
    const rpcCalls = []
    const rpc = { launchOptions: { env: {} }, command: async (...args) => { rpcCalls.push(args); return { success: true } } }
    const previous = agent.setProviderConfig
    agent.setProviderConfig = AgentController.prototype.setProviderConfig.bind({ rpc })
    const command = speed => spec.run({ device: { agent: true }, handlers: { models: host.remoteModels, command: host.executeRemoteCommand } }, spec.parse({ sessionId: 'pending-2', provider: model.provider, modelId: model.id, speed, rememberDefault: true }))
    unsaved.running = true
    assert.equal((await command('fast')).status, 409)
    unsaved.running = false
    assert.equal((await command('ultrafast')).ok, true)
    assert.deepEqual(rpcCalls, [['set_runtime_config', { provider: { fastMode: 'ultrafast' } }]])
    assert.equal(rpc.launchOptions.env.PI_PROVIDER_FAST_MODE, 'ultrafast')
    assert.equal((await host.remoteHistory('pending-2', 1)).data.speed, 'ultrafast')
    assert.equal(JSON.parse(await readFile(join(root, 'yan', 'desktop.json'), 'utf8')).defaultSessionSpeed, undefined)
    const expectedSpeed = { provider: model.provider, modelId: model.id, speed: 'fast' }
    const changed = await host.executeRemoteCommand({ action: 'send', sessionId: 'pending-2', text: 'wrong speed', expectedSpeed })
    assert.equal(changed.status, 409)
    assert.ok(!sent.includes('wrong speed'))
    assert.equal((await command('standard')).ok, true)
    agent.setProviderConfig = previous
    speeds.length = 0
  }
  const list = agent.listModels
  agent.listModels = async () => [model, ...(await list())]
  const draft = await host.remoteModels()
  assert.equal(draft.data.current.id, 'f', '新任务用上次选的模型，不能借用正在运行的会话模型')
  assert.equal(draft.data.models[0].draftSpeed.ultrafastSupported, true)
  assert.equal(draft.data.models[1].draftSpeed, undefined)
  assert.equal(draft.data.thinking, null, '不支持思考的模型没有档位可选')
  await mkdir(join(root, 'pi'), { recursive: true })
  await writeFile(join(root, 'pi', 'settings.json'), JSON.stringify({ defaultThinkingLevel: 'max', modelThinkingLevels: { 'p/m': 'low' } }), 'utf8')
  const levelsOf = { m: ['off', 'low', 'high'], f: ['off', 'low', 'medium', 'high'], h: ['off'] }
  agent.listModels = async () => (await list()).map((item) => ({ ...item, thinkingLevels: levelsOf[item.id] }))
  const leveled = await host.remoteModels()
  assert.deepEqual(leveled.data.thinking, { level: 'high', levels: levelsOf.f }, '默认档位超出模型能力时取最近一档')
  assert.equal(leveled.data.models.find((item) => item.id === 'm')?.draftThinking, undefined, '隐藏的模型不出现在新任务里')
  assert.deepEqual(leveled.data.models.find((item) => item.id === 'f').draftThinking, { level: 'high', levels: levelsOf.f })
  assert.equal((await host.remoteModels('pending-2')).data.models[0].draftThinking, undefined, '已有会话只看自己的档位')
  agent.listModels = async () => badgeSlots.slice(0, 2).map(provider => ({ provider, id: 'gpt', name: 'GPT', email: 'fake@example.test', key: 'chatgpt:secret', access: 'token-fixture' }))
  const paired = (await host.remoteModels(undefined, true)).data
  assert.deepEqual(Object.keys(paired.accountBadges), badgeSlots.slice(0, 2))
  assert.deepEqual(paired.accountBadges[badgeSlots[0]], { text: 'AB', color: 'blue' })
  assert.doesNotMatch(JSON.stringify(paired), /accountHints|@|chatgpt:|token-fixture/)
  assert.equal((await host.remoteModels()).data.accountBadges, undefined)
  agent.listModels = async () => [{ provider: badgeSlots[0], id: 'gpt' }]
  assert.equal((await host.remoteModels(undefined, true)).data.accountBadges, undefined)
  agent.listModels = async () => [
    ...await list(),
    ...badgeSlots.flatMap(provider => ['hide', 'star'].map(id => ({ id, provider, accountDefault: provider === badgeSlots[1] })))
  ]
  const migrated = (await host.remoteModels()).data
  assert.deepEqual(migrated.models.filter(m => m.id === 'hide').map(m => m.provider), [badgeSlots[0], badgeSlots[2]])
  assert.deepEqual(migrated.providerOrder, [badgeSlots[1], badgeSlots[2], 'p', badgeSlots[0]])
  assert.deepEqual(migrated.favorites.filter(m => m.id === 'star'), [{ provider: badgeSlots[1], id: 'star' }])
  agent.listModels = list
  const updateSpeed = agent.setProviderConfig
  agent.setProviderConfig = async () => ({ ok: false, error: 'RPC rejected' })
  assert.equal((await speed('fast')).status, 409)
  assert.deepEqual(speeds, [], '运行时拒绝时不应保存')
  agent.setProviderConfig = updateSpeed
  const inflight = speed('fast')
  assert.equal((await speed('standard')).status, 409, '不同的速度请求不能交错写入')
  assert.equal((await inflight).ok, true)
  agent.getState = originalState

  const history = await host.remoteHistory('pending-2', 10)
  assert.equal(history.ok, true, '未落盘的新会话历史返回空页，手机端可直接打开')
  assert.equal(history.data.session.id, 'pending-2', '空页带上会话摘要')
  assert.equal(history.data.messages.length, 0, '未落盘会话没有历史消息')

  agent.live = { id: 's7', role: 'assistant', text: '正在生成的半段回复', timestamp: 3, thinkingLive: true }
  const streaming = await host.remoteHistory('pending-2', 10, undefined, () => 41)
  assert.equal(streaming.data.messageSeq, 41, '尾页附带实时消息序号')
  assert.deepEqual(streaming.data.messages.map((m) => [m.id, m.text]), [['s7', '正在生成的半段回复']], '运行中的回复追加在历史末尾，手机端能实时看到')
  agent.live.toolCalls = [{ id: 'private' }]
  const partial = await host.remoteHistory('pending-2', 8, undefined, () => 42, true)
  assert.equal(partial.data.liveOnly, true)
  assert.equal(partial.data.messageSeq, 42)
  assert.equal(partial.data.messages[0].text, agent.live.text)
  assert.equal(partial.data.messages[0].toolCalls, undefined)
  agent.getState = () => ({ ...originalState(), sessionId: 'different' })
  assert.equal((await host.remoteHistory('pending-2', 8, undefined, () => 43, true)).data.messages.length, 0)
  agent.getState = originalState
  const older = await host.remoteHistory('pending-2', 10, 's7', () => 42)
  assert.equal(older.data?.messageSeq, undefined, '旧页不能推进实时游标')
  assert.equal(older.data?.messages?.some((m) => m.id === 's7') ?? false, false, '往前翻页不带运行中的回复')
  agent.live = null

  const missingHistory = await host.remoteHistory('nowhere', 10)
  assert.equal(missingHistory.status, 404, '不存在的会话历史仍然 404')

  const before = selections.length
  const plain = await host.executeRemoteCommand({ action: 'new' })
  assert.equal(plain.ok, true, '手机新建会话')
  assert.ok(!selections[before].cwd.endsWith('-wt'), '不选工作树时用原目录')
  const inTree = await host.executeRemoteCommand({ action: 'new', worktree: true })
  assert.equal(inTree.ok, true, '手机可在新工作树里新建会话')
  assert.ok(selections.at(-1).cwd.endsWith('-wt'), '选工作树时在电脑新建的工作树目录里开会话')
  worktreeFails = true
  const failed = await host.executeRemoteCommand({ action: 'new', worktree: true })
  assert.equal(failed.status, 409, '建工作树失败时返回 409')
  assert.equal(failed.code, 'worktree_failed', '失败带错误码')
  assert.equal(selections.length, before + 2, '建工作树失败时不开会话')
} finally {
  await rm(root, { recursive: true, force: true })
}
