import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const runtime = await compile('src/renderer/src/state/session-runtime.ts', { platform: 'neutral' })
  runSessionRuntimeTests(ok, runtime.reduceSessionRuntime, runtime.sessionRuntimeKey, runtime.updateSessionRuntime, runtime.migrateSessionRuntime)

  const map = {}
  let inspected = false
  for (let i = 0; i < 6; i++) {
    const sessionId = `cold-${i}`
    const owner = { sessionId, runId: sessionId, generation: 1 }
    const entry = runtime.updateSessionRuntime({}, owner, { draft: i === 0 ? '待发送' : '' })[sessionId]
    const message = { id: sessionId, role: 'assistant', get text() { if (i < 2) inspected = true; return 'ok' } }
    map[sessionId] = { ...entry, messages: [message], touchedAt: i }
  }
  const cold = runtime.pruneSessionRuntimes(map, new Set())
  ok(!inspected && !cold['cold-1'], '冷缓存名额已满时不再遍历待淘汰历史的内容')
  ok(cold['cold-0'].draft === '待发送' && !cold['cold-0'].messages.length, '过期历史释放后仍保留草稿')
  ok(runtime.pruneSessionRuntimes(cold, new Set()) === cold, '反复裁剪不重建已瘦身的草稿和整个缓存')
  const large = { ...map['cold-5'], messages: [{ id: 'big', text: 'x'.repeat(5 * 1024 * 1024) }] }
  const image = { id: 'img', name: 'a.png', mimeType: 'image/png', size: 1, data: 'x', preview: 'x' }
  const imageOnly = { ...map['cold-5'], messages: [], draft: '', draftAttachments: [image] }
  ok(runtime.pruneSessionRuntimes({ imageOnly }, new Set()).imageOnly?.draftAttachments[0].id === 'img', '只有图片的草稿不会被当成空会话裁掉')
  ok(runtime.hasDraftContent(imageOnly) && !runtime.hasDraftContent({ draft: ' ', draftAttachments: [] }), '只有图片也算草稿，空白不算')

  const owner = { sessionId: 'sent', runId: 'r', generation: 1 }
  const early = { 'run:r': { ...imageOnly, runtime: { ...owner, sessionId: '' }, draft: '先写的' } }
  const moved = runtime.migrateSessionRuntime(early, owner)
  ok(moved.sent.draft === '先写的' && moved.sent.draftAttachments.length === 1, '会话编号到位后草稿和图片一起迁过去')
  const cleared = runtime.updateSessionRuntime(moved, owner, { draft: '', draftAttachments: [] })
  const again = runtime.migrateSessionRuntime(cleared, owner)
  ok(!runtime.hasDraftContent(again.sent), '发送清空后，再次推送不会把旧草稿拷回来')
  ok(!runtime.hasDraftContent(runtime.migrateSessionRuntime(again, { ...owner, sessionId: 'next' }).next), '同一进程换到新会话也不带上旧草稿')

  ok(!runtime.pruneSessionRuntimes({ large }, new Set()).large, '超预算的冷历史被释放')
  ok(runtime.pruneSessionRuntimes({ large }, new Set(['large'])).large === large, '受保护的前台历史不会因预算被裁掉')
})

export function runSessionRuntimeTests(ok, reduceSessionRuntime, sessionRuntimeKey, updateSessionRuntime, migrateSessionRuntime) {
  const runtimeA = { sessionId: 'session-a', runId: 'r1', projectId: 'project-a', generation: 1 }
  const runtimeB = { sessionId: 'session-b', runId: 'r2', projectId: 'project-b', generation: 1 }
  const user = { id: 'u1', role: 'user', text: 'hello' }
  const assistant = { id: 'a1', role: 'assistant', text: '', thinking: '' }

  let map = {}
  ok(sessionRuntimeKey(runtimeA) === 'session-a', '会话缓存优先使用稳定 sessionId')
  map = reduceSessionRuntime(map, runtimeA, { ch: 'sync', payload: [user, assistant] })
  map = reduceSessionRuntime(map, runtimeA, { ch: 'msg-update', payload: { id: 'a1', patch: { textDelta: 'world', thinkingDelta: '先想' } } })
  ok(map['session-a'].messages[1].text === 'world', '后台会话保留 text 增量')
  ok(map['session-a'].messages[1].thinking === '先想', '后台会话保留 thinking 增量')

  map = reduceSessionRuntime(map, runtimeA, {
    ch: 'tool',
    payload: {
      msgId: 'a1',
      call: { id: 't1', name: 'bash', args: {}, status: 'running', output: 'one' }
    }
  })
  map = reduceSessionRuntime(map, runtimeA, {
    ch: 'tool',
    payload: {
      msgId: 'a1',
      call: { id: 't1', name: 'bash', args: {}, status: 'ok', output: 'ignored' },
      outputDelta: 'two'
    }
  })
  ok(map['session-a'].messages[1].toolCalls[0].output === 'onetwo', '工具输出按增量追加而不是覆盖')

  map = reduceSessionRuntime(map, runtimeB, { ch: 'msg-add', payload: { id: 'b1', role: 'assistant', text: '后台 B' } })
  ok(map['session-a'].messages.length === 2 && map['session-b'].messages.length === 1, 'A/B 后台事件分别落入各自会话')

  const before = map['session-a']
  const stale = { ...runtimeA, generation: 0 }
  map = reduceSessionRuntime(map, stale, { ch: 'msg-add', payload: { id: 'late', role: 'assistant', text: '迟到' } })
  ok(map['session-a'] === before, '低代次迟到事件被丢弃')

  map = reduceSessionRuntime(map, { ...runtimeA, generation: 2 }, {
    ch: 'state',
    payload: { sessionId: 'session-a', thinkingLevel: 'high', availableThinkingLevels: [], isStreaming: true, isCompacting: false, messageCount: 2, pendingMessageCount: 0, cwd: 'C:/a' }
  })
  ok(map['session-a'].runtime.generation === 2 && map['session-a'].session.isStreaming, '新代次可以推进状态快照')

  const modelA = {
    id: 'model-a', name: 'Model A', provider: 'test', reasoning: true, contextWindow: 128000
  }
  const commandsA = [{ name: 'deploy', source: 'yan', executable: true }]
  map = updateSessionRuntime(map, { ...runtimeA, generation: 2 }, {
    draft: 'A 的草稿',
    models: [modelA],
    thinkingLevels: ['low', 'high'],
    commands: commandsA
  })
  ok(map['session-a'].draft === 'A 的草稿', '草稿按会话缓存')
  ok(map['session-a'].models[0].id === 'model-a' && map['session-a'].thinkingLevels[1] === 'high', '模型与思考档按会话缓存')
  ok(map['session-a'].commands[0].name === 'deploy', '命令列表按会话缓存')

  map = updateSessionRuntime(map, runtimeB, { draft: 'B 的草稿' })
  ok(map['session-a'].draft === 'A 的草稿' && map['session-b'].draft === 'B 的草稿', 'A/B 草稿不会互相覆盖')
  const beforeDataReplacement = map['session-a']
  map = updateSessionRuntime(map, { ...runtimeA, generation: 1 }, { draft: '旧草稿', commands: [] })
  ok(map['session-a'] === beforeDataReplacement, '低代次能力/草稿写入同样被丢弃')

  let early = updateSessionRuntime({}, { sessionId: '', runId: 'r-early', generation: 1 }, {
    draft: '启动早期草稿',
    models: [modelA],
    thinkingLevels: ['medium'],
    commands: commandsA
  })
  early = migrateSessionRuntime(early, { sessionId: 'session-early', runId: 'r-early', generation: 1 })
  ok(early['session-early'].draft === '启动早期草稿', '启动早期草稿迁移到稳定 sessionId')
  ok(early['session-early'].models[0].id === 'model-a' && early['session-early'].commands[0].name === 'deploy', '启动早期能力列表随身份迁移')

  const beforeRunReplacement = map['session-a']
  map = reduceSessionRuntime(map, { sessionId: 'session-a', runId: 'r-old', generation: 1 }, {
    ch: 'msg-add',
    payload: { id: 'late-run', role: 'assistant', text: '旧运行实例迟到' }
  })
  ok(map['session-a'] === beforeRunReplacement, '不同 runId 的低代次事件同样被稳定 sessionId 闸门丢弃')

  map = reduceSessionRuntime(map, runtimeA, {
    ch: 'subagent',
    payload: {
      id: 'sub-1',
      task: '全局子任务',
      cwd: 'C:/repo',
      isolation: 'worktree',
      status: 'running',
      startedAt: 1,
      transcript: [],
      review: 'none'
    }
  })
  ok(!Object.prototype.hasOwnProperty.call(map['session-a'], 'subagents'), '全局子代理事件不进入会话缓存')

  const runtimeUi = { sessionId: 'session-ui', runId: 'r-ui', generation: 1 }
  map = reduceSessionRuntime(map, runtimeUi, {
    ch: 'ui-request',
    payload: { id: 'ui-1', method: 'select', title: '选一个', options: ['a', 'b'], createdAt: 1 }
  })
  ok(map['session-ui'].uiRequests.length === 1, 'ui-request 进了会话缓存')
  map = updateSessionRuntime(map, runtimeUi, { uiRequests: [] })
  ok(map['session-ui'].uiRequests.length === 0, 'uiRequests 可以由缓存补丁清空（防止投影时复活）')

  map = reduceSessionRuntime(map, runtimeUi, {
    ch: 'ui-request',
    payload: { id: 'ui-remote', method: 'select', title: '手机来答', options: ['a', 'b'], createdAt: 2 }
  })
  ok(map['session-ui'].uiRequests.length === 1, '手机答复前 ui-request 仍在缓存')
  map = reduceSessionRuntime(map, runtimeUi, { ch: 'ui-resolved', payload: { id: 'ui-remote', by: 'remote' } })
  ok(map['session-ui'].uiRequests.length === 0, 'ui-resolved（手机答复）从会话缓存移除，不会随投影复活')

  map = reduceSessionRuntime(map, runtimeUi, { ch: 'todos', payload: [] })
  ok(map['session-ui'].uiRequests.length === 0, '后续事件不会把已清的请求带回来')

}
