import './lib/test-isolate.mjs'
import { mock } from 'node:test'
import { runSuite, sleep } from './lib/test-suite.mjs'
import { loadRendererStore } from './lib/store-test-fixture.mjs'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withTestDir } from './lib/test-env.mjs'

const OLD_STATS = { tokens: { input: 1000, output: 2000, cacheRead: 0, cacheWrite: 0, total: 999999 }, cost: 42, toolCalls: 30, userMessages: 30, assistantMessages: 30 }
const stats = (total) => ({ ...OLD_STATS, tokens: { ...OLD_STATS.tokens, total } })
const sessions = [
  { path: 'A', id: 'sess-a', cwd: 'C:/proj', scope: 'global', title: 'A' },
  { path: 'B', id: 'sess-b', cwd: 'C:/proj', scope: 'global', title: 'B' }
]

await runSuite(import.meta.url, async (ok, compile) => {
  {
    const stale = Promise.withResolvers()
    let reads = 0
    const { useStore, restore } = await loadRendererStore({ listSessions: () => ++reads === 1 ? stale.promise : [sessions[1]] })
    try {
      const first = useStore.getState().refreshSessions()
      useStore.getState().applyPush({ ch: 'sessions-changed', payload: null })
      await sleep(0)
      stale.resolve(sessions)
      await first
      assert.deepEqual(useStore.getState().sessions.map(s => s.id), ['sess-b'])
      ok(true, '远端删除后，旧目录晚到不能恢复已删除的会话')
    } finally { restore() }
  }

  // 1. session-stats-isolation & session-switch (shared single store instance!)
  {
    const peekDelays = new Map(), selectDelays = new Map(), selected = []
    let versionedPeek = null, runnerStatusList = [], sessionIdFor = (p) => (p === 'A' ? 'sess-a' : p === 'B' ? 'sess-b' : p)
    const { useStore, restore } = await loadRendererStore({
      peekSession: async (path, opts) => {
        await sleep(peekDelays.get(path) ?? 0)
        if (versionedPeek && path === 'A') return opts?.ifVersion === versionedPeek.version ? { unchanged: true } : versionedPeek
        return { messages: [{ id: `msg-${path}`, role: 'user', text: path }], sessionId: sessionIdFor(path), truncated: 0, total: 1 }
      },
      selectSession: async (target) => {
        selected.push(target.sessionFile ?? target.sessionId)
        await sleep(selectDelays.get(target.sessionId) ?? 0)
        return target.sessionFile && target.preview ? { ok: true, deferred: true, sessionId: target.sessionId } : { ok: true, runId: `run-${target.sessionId}`, sessionId: target.sessionId }
      },
      newSession: async () => ({ ok: true, id: 'run-new', runId: 'run-new', sessionId: 'sess-new' }),
      runnerStatuses: async () => runnerStatusList,
      listSessions: async () => [],
      listModels: async () => [],
      listThinkingLevels: async () => [],
      listCommands: async () => [],
      getGoal: async () => ({ goal: null })
    })
    try {
      const resetView = (over = {}) => useStore.setState({
        sessions, settings: { cwd: 'C:/proj', projects: [] }, session: { sessionId: 'sess-a', cwd: 'C:/proj' },
        messages: [{ id: 'mA', role: 'user', text: 'A' }], stats: OLD_STATS,
        runners: [{ id: 'r1', runId: 'r1', generation: 1, sessionId: 'sess-a', isActive: true }],
        activeRunnerId: 'r1', sessionRuntimes: {}, peekedPath: 'A', peekedSessionId: 'sess-a',
        peekNote: null, pendingActivation: null, goal: null, handoff: null, notices: [], ...over
      })

      for (const messages of [[], [{ id: 'saved', role: 'user', text: '保留内容' }]]) {
        resetView()
        versionedPeek = { messages, sessionId: 'sess-a', damaged: 'header', truncated: 0, total: messages.length }
        await useStore.getState().switchSession('A')
        const damaged = useStore.getState()
        ok(damaged.peekNote?.damaged && !damaged.switchLoading && !damaged.session, '损坏预览不显示新会话，也不挂接旧实例')
        assert.deepEqual(damaged.messages, messages)
        ok(!await damaged.ensureActivated() && !selected.length, '不能激活损坏文件或发往上一个会话')
      }
      versionedPeek = null
      await useStore.getState().switchSession('B')
      ok(!useStore.getState().peekNote && await useStore.getState().ensureActivated(), '切到正常会话解除只读')
      selected.length = 0

      // stats-isolation
      resetView()
      await useStore.getState().switchSession('B')
      ok(useStore.getState().stats === null && useStore.getState().pendingActivation?.sessionFile === 'B' && useStore.getState().messages[0]?.id === 'msg-B', 'preview 不残留旧会话用量并铺上新内容')

      resetView()
      peekDelays.set('B', 80)
      const pending = useStore.getState().switchSession('B')
      ok(useStore.getState().stats === null && useStore.getState().peekedSessionId === 'sess-b', '点击新会话同步清空 stats 并钉住新 peek 身份')
      useStore.getState().applyPush({ ch: 'stats', runtime: { sessionId: 'sess-a', runId: 'r1', projectId: 'C:/proj', generation: 1 }, payload: stats(999999) })
      ok(useStore.getState().stats === null, '间隙内旧会话 stats 不投影到当前视图')
      await pending
      ok(useStore.getState().stats === null && useStore.getState().sessionRuntimes['sess-a']?.stats?.tokens?.total === 999999, '收尾后无旧 stats 且旧缓存保留')
      peekDelays.delete('B')

      resetView({ session: { sessionId: 'sess-b' }, peekedSessionId: 'sess-b', peekedPath: null, stats: null })
      useStore.getState().applyPush({ ch: 'stats', runtime: { sessionId: 'sess-b', runId: 'r1', projectId: 'C:/proj', generation: 1 }, payload: stats(7) })
      ok(useStore.getState().stats?.tokens?.total === 7, '新会话 stats 正常投影')

      const snapshotB = { runtime: { sessionId: 'sess-b', runId: 'r1', projectId: 'C:/proj', generation: 1 }, session: null, messages: [], stats: stats(11), queue: { steering: [], followUp: [] }, todos: [], todoHistory: [], uiRequests: [], statuses: {}, widgets: {}, goal: null, draft: '', models: [], thinkingLevels: [], commands: [] }
      resetView({ session: { sessionId: 'sess-b' }, peekedSessionId: 'sess-b', peekedPath: null, stats: null, sessionRuntimes: { 'sess-b': snapshotB } })
      runnerStatusList = [{ id: 'r1', runId: 'r1', generation: 1, sessionId: 'sess-b', isActive: true }]
      await useStore.getState().syncRunners()
      ok(useStore.getState().stats?.tokens?.total === 11, 'syncRunners 接回权威 runtime stats')
      runnerStatusList = []

      resetView()
      await useStore.getState().newSession({ scope: 'global' })
      ok(useStore.getState().stats === null && useStore.getState().messages.length === 0, 'newSession 清空用量与消息')
      resetView()
      useStore.getState().applyPush({ ch: 'tray-select-session', payload: { sessionId: 'tray-b', cwd: 'C:/proj' } })
      await sleep(30)
      ok(useStore.getState().stats === null, '托盘无路径选择清空旧用量')

      // session-switch races, versioned peek & tray selection
      sessionIdFor = (p) => p
      useStore.setState({ sessions, settings: { cwd: 'C:/proj', projects: [] }, session: null, messages: [] })
      peekDelays.set('A', 150); peekDelays.set('B', 20); selected.length = 0
      const f1 = useStore.getState().switchSession('A')
      await sleep(30)
      const f2 = useStore.getState().switchSession('B')
      await Promise.all([f1, f2])
      ok(useStore.getState().messages[0]?.id === 'msg-B' && selected.includes('B') && !selected.includes('A') && useStore.getState().pendingActivation?.sessionFile !== 'A', '快速连点后点击胜出且旧点击不请求激活')

      useStore.setState({ sessions, settings: { cwd: 'C:/proj', projects: [] }, session: null, messages: [] })
      peekDelays.set('A', 120); peekDelays.set('B', 60); selected.length = 0
      const p1 = useStore.getState().switchSession('A'), p2 = useStore.getState().switchSession('B')
      await sleep(10)
      const p3 = useStore.getState().switchSession('A')
      await Promise.all([p1, p2, p3])
      ok(useStore.getState().messages[0]?.id === 'msg-A' && selected.filter((p) => p === 'A').length === 1, '三次快切最后一次生效且同会话只激活一次')

      resetView({ session: null, messages: [], activeRunnerId: 'old-run', peekedPath: null, peekedSessionId: null })
      peekDelays.clear()
      const cachedMsgs = [{ id: 'cached-a', role: 'user', text: '第一版' }]
      versionedPeek = { messages: cachedMsgs, total: 1, truncated: 1, bytes: 32, sessionId: 'sess-a', version: 'v1' }
      await useStore.getState().switchSession('A')
      await useStore.getState().switchSession('B')
      await useStore.getState().switchSession('A')
      ok(useStore.getState().messages === cachedMsgs && useStore.getState().peekNote?.truncated === 1, '未变化时复用版本化预览消息')
      versionedPeek = { ...versionedPeek, version: 'v2', messages: [{ ...cachedMsgs[0], text: '第二版' }] }
      await useStore.getState().switchSession('A')
      ok(useStore.getState().messages[0]?.text === '第二版', '版本变化后采用新正文')
      versionedPeek = null

      const tray = (id) => useStore.getState().applyPush({ ch: 'tray-select-session', payload: { sessionId: id, cwd: 'C:/proj' } })
      resetView({ session: null, messages: [], activeRunnerId: 'old-run', peekedPath: null, peekedSessionId: null })
      selected.length = 0; peekDelays.set('A', 100)
      const hist = useStore.getState().switchSession('A')
      await sleep(10); tray('tray-b'); await hist; await sleep(20)
      ok(!selected.includes('A') && useStore.getState().pendingActivation === null && useStore.getState().activeRunnerId === 'run-tray-b' && useStore.getState().peekedSessionId !== 'sess-a', '托盘选择使旧历史读取失效')

      resetView({ session: null, messages: [], activeRunnerId: 'old-run', peekedPath: null, peekedSessionId: null })
      selectDelays.set('tray-b', 100); peekDelays.set('A', 10)
      tray('tray-b'); await sleep(10); await useStore.getState().switchSession('A'); await sleep(110)
      ok(useStore.getState().pendingActivation?.sessionFile === 'A' && useStore.getState().activeRunnerId !== 'run-tray-b', '托盘旧响应不覆盖新历史选择')

      resetView({ session: null, messages: [], activeRunnerId: 'old-run', peekedPath: null, peekedSessionId: null })
      selectDelays.set('tray-b', 100)
      tray('tray-b'); await sleep(10); tray('tray-c'); await sleep(130)
      ok(useStore.getState().activeRunnerId === 'run-tray-c', '连续托盘选择采用最后响应')
      selectDelays.clear()

      resetView({ session: null, messages: [{ id: 'old-history', role: 'user', text: 'A' }], activeRunnerId: 'old-run', peekedPath: 'A', peekedSessionId: 'sess-a' })
      useStore.getState().applyPush({ ch: 'sync', runtime: { sessionId: 'tray-b', runId: 'run-tray-b', projectId: 'p', generation: 1 }, payload: [{ id: 'tray-message', role: 'assistant', text: 'B' }] })
      tray('tray-b'); await sleep(30)
      ok(useStore.getState().messages[0]?.id === 'tray-message' && useStore.getState().peekedPath === null && useStore.getState().peekNote === null, '托盘选择投影目标缓存并清除旧历史路径')
    } finally { restore() }
  }

  await withTestDir('damage-flow-', async dir => {
    const { readSessionMessages, sessionResumeError } = await compile('src/main/session-reader.ts')
    const { createSessionPreview } = await compile('src/main/session-preview.ts')
    const path = join(dir, 'A.jsonl'), other = join(dir, 'B.jsonl')
    const header = id => JSON.stringify({ type: 'session', version: 3, id, cwd: dir }) + '\n'
    const row = (id, parentId, content) => JSON.stringify({ type: 'message', id, parentId, message: { role: 'user', content } }) + '\n'
    const a = row('a', null, '前文'), b = row('b', 'a', '后文')
    const zeros = '\0'.repeat(1024)
    await writeFile(other, header('B') + row('old', null, '别的会话'))
    let running = false, active, selected = [], sent = []
    const peek = createSessionPreview(file => readSessionMessages(file), async () => undefined, undefined, () => running)
    const { useStore, restore } = await loadRendererStore({
      peekSession: peek,
      selectSession: async target => {
        selected.push(target.sessionId)
        if (target.preview) return { ok: true, sessionId: target.sessionId, deferred: true }
        const error = await sessionResumeError(target.sessionFile)
        if (error) return { ok: false, error }
        const runtime = { sessionId: target.sessionId, runId: 'r-' + target.sessionId, generation: 1 }
        active = { ...runtime, id: runtime.runId, isActive: true, sessionFile: target.sessionFile }
        useStore.getState().applyPush({ ch: 'state', runtime, payload: { sessionId: target.sessionId, sessionFile: target.sessionFile, cwd: dir } })
        const result = await readSessionMessages(target.sessionFile)
        if (result.damaged && !running) {
          for (const payload of [[], result.messages.slice(-1)]) {
            useStore.getState().applyPush({ ch: 'sync', runtime, payload })
            assert.deepEqual(useStore.getState().messages, result.messages, '激活中的空快照或仅有末段的快照不清除已恢复消息')
          }
        }
        useStore.getState().applyPush({ ch: 'sync', runtime, payload: result.messages })
        return { ok: true, ...runtime }
      },
      runnerStatuses: async () => active ? [active] : [],
      send: async (text, _images, _mode, owner) => { sent.push([text, owner?.sessionId]); return { ok: true } },
      listModels: async () => [], listCommands: async () => [], listThinkingLevels: async () => []
    })
    try {
      const get = useStore.getState
      useStore.setState({ sessions: [{ id: 'A', path, cwd: dir }, { id: 'B', path: other, cwd: dir }], settings: { cwd: dir, projects: [] } })
      for (const [name, raw, damage, texts] of [
        ['no header', a, 'header', ['前文']], ['all zero', zeros, 'header', []],
        ['late header', zeros.repeat(100) + '\n' + header('A') + a, 'partial', ['前文']],
        ['zero line', header('A') + a + zeros + '\n' + b, 'partial', ['前文', '后文']],
        ['gap', header('A') + a + '{bad}\n' + row('c', 'lost', '后文'), 'gap', ['前文', '后文']],
        ['cut', header('A') + a + b.slice(0, -4), 'tail', ['前文']],
        ['running', header('A') + a + b.slice(0, -4), undefined, ['前文']],
        ['healthy', header('A') + a + b, undefined, ['前文', '后文']]
      ]) {
        await get().switchSession(other)
        assert.equal(get().peekNote, null)
        assert.deepEqual(get().messages.map(m => m.text), ['别的会话'])
        await writeFile(path, raw)
        // 头部扫描窗口之外才出现 session 记录时，列表只能以路径暂代 ID。
        useStore.setState({ sessions: [{ id: name === 'late header' ? path : 'A', path, cwd: dir }, { id: 'B', path: other, cwd: dir }] })
        running = name === 'running'
        selected = []; sent = []
        await get().switchSession(path)
        assert.deepEqual(get().messages.map(m => m.text), texts, name)
        assert.equal(get().peekNote?.damaged, damage, name)
        const allowed = damage !== 'header'
        assert.equal(await get().send('继续'), allowed, name + ': ' + JSON.stringify(get().notices))
        assert.deepEqual(sent, allowed ? [['继续', 'A']] : [], name)
        assert.deepEqual(selected, allowed ? ['A', 'A'] : [], name)
        get().applyPush({ ch: 'sync', runtime: { sessionId: 'B', runId: 'r-B', generation: 1 }, payload: [{ id: 'm0', role: 'user', text: '别的会话' }] })
        assert.deepEqual(get().messages.map(m => m.text), texts, name)
        assert.equal(get().peekNote?.damaged, damage, name)
        assert.equal(await readFile(path, 'utf8'), raw)
      }
    } finally { restore() }
  })

  // 2. session-reattach
  {
    const runtime = await compile('src/renderer/src/state/session-runtime.ts', { platform: 'neutral' })
    mock.timers.enable({ apis: ['setTimeout'] })
    const { useStore, restore } = await loadRendererStore({}, { docOverrides: { documentElement: { lang: 'zh-CN' } } })
    try {
      const runtimeA = { sessionId: 'sess-a', runId: 'r1', projectId: 'p', generation: 1 }
      const message = (id, role, text) => ({ id, role, text, timestamp: 1 })
      const persisted = [message('m0', 'user', '第一轮'), message('m1', 'assistant', '第一轮回复')]
      const statePayload = (sessionId, streaming) => ({ sessionId, sessionFile: `C:/sessions/${sessionId}.jsonl`, cwd: 'C:/proj', isAgentRunning: streaming, isStreaming: streaming, isCompacting: false, availableThinkingLevels: [] })
      const settle = async () => {
        for (let i = 0; i < 6; i++) { mock.timers.tick(0); await new Promise(resolve => setImmediate(resolve)) }
      }

      let m = runtime.reduceSessionRuntime({}, runtimeA, { ch: 'state', payload: statePayload('sess-a', false) })
      ok(!m['sess-a'].messagesLoaded && m['sess-a'].messages.length === 0, 'state 推送快照标记历史未知')
      m = runtime.reduceSessionRuntime(m, runtimeA, { ch: 'sync', payload: persisted })
      ok(m['sess-a'].messagesLoaded && m['sess-a'].messages.map((x) => x.id).join() === 'm0,m1', 'sync 标记历史已知')
      ok(runtime.reduceSessionRuntime({}, runtimeA, { ch: 'sync', payload: [] })['sess-a'].messagesLoaded, '空 sync 也是权威历史')
      let m2 = runtime.reduceSessionRuntime({}, runtimeA, { ch: 'state', payload: statePayload('sess-a', true) })
      ok(runtime.reduceSessionRuntime(m2, runtimeA, { ch: 'msg-add', payload: message('m9', 'assistant', '') })['sess-a'].messagesLoaded, 'msg-add 标记历史已知')
      m2 = runtime.reduceSessionRuntime(m2, runtimeA, { ch: 'msg-update', payload: { id: 'm9', patch: { textDelta: '迟到' } } })
      m2 = runtime.reduceSessionRuntime(m2, runtimeA, { ch: 'tool', payload: { msgId: 'm9', call: { id: 't1', name: 'read', args: {} } } })
      ok(!runtime.reduceSessionRuntime(m2, runtimeA, { ch: 'stats', payload: { totalMessages: 3 } })['sess-a'].messagesLoaded, '非 sync/msg-add 不标记历史已知')

      const reset = () => useStore.setState({
        sessions: [{ path: 'C:/sessions/sess-a.jsonl', id: 'sess-a', cwd: 'C:/proj', scope: 'global', title: 'A' }],
        settings: { cwd: 'C:/proj', projects: [], lang: 'zh-CN' }, session: statePayload('sess-a', false), messages: persisted,
        activeRunnerId: 'r1', runners: [{ id: 'r1', runId: 'r1', generation: 1, isActive: true, sessionId: 'sess-a', cwd: 'C:/proj' }],
        sessionRuntimes: {}, peekedPath: null, peekedSessionId: null, peekNote: null, pendingActivation: null,
        queue: { steering: [], followUp: [] }, todos: [], todoHistory: [], uiRequests: [], statuses: {}, widgets: {}, widgetPlacements: {}, stats: null, notices: [], attachments: [], queueRestore: null, switchLoading: false
      })
      reset()
      useStore.getState().applyPush({ ch: 'state', runtime: runtimeA, payload: statePayload('sess-a', true) })
      useStore.getState().applyPush({ ch: 'runners', payload: [{ id: 'r1', runId: 'r1', generation: 1, isActive: true, sessionId: 'sess-a', cwd: 'C:/proj' }] })
      useStore.getState().applyPush({ ch: 'msg-update', runtime: runtimeA, payload: { id: 'm9', patch: { textDelta: '未同步' } } })
      await settle()
      ok(useStore.getState().messages.map((x) => x.id).join() === 'm0,m1', '重连仅收到 state/runners/迟到增量时不清空已恢复消息')
      useStore.getState().applyPush({ ch: 'sync', runtime: runtimeA, payload: [...persisted, message('m2', 'user', '提问'), message('m3', 'assistant', '半截')] })
      useStore.getState().applyPush({ ch: 'msg-update', runtime: runtimeA, payload: { id: 'm3', patch: { textDelta: '回复继续说' } } })
      await settle()
      ok(useStore.getState().messages.map((x) => x.id).join() === 'm0,m1,m2,m3' && useStore.getState().messages.at(-1).text === '半截回复继续说' && useStore.getState().sessionRuntimes['sess-a'].messagesLoaded, '重连 sync 与后续流式增量正常合并')
    } finally {
      restore()
      try {
        assert.doesNotThrow(() => mock.timers.tick(3000), '销毁重连夹具后不能再向已卸载的窗口发补读')
      } finally { mock.timers.reset() }
    }
  }

  {
    const waits = new Map()
    const { useStore, restore } = await loadRendererStore({
      providerQuota: async () => ({ supported: true, windows: [{ used: 100, total: 100, resetAt: Date.now() + 60000 }] }),
      quotaResume: async (action, sessionId) => {
        if (action === 'arm') waits.set(sessionId, { sessionId })
        if (action === 'cancel') waits.delete(sessionId)
        useStore.getState().applyPush({ ch: 'quota-resumes', payload: [...waits.values()] })
        return true
      }
    })
    try {
      for (const sessionId of ['a', 'b']) {
        useStore.setState({ session: { sessionId, model: { provider: 'p', id: 'm' } } })
        ok(await useStore.getState().armQuotaResume(), '两个会话可以同时登记，当前：' + sessionId)
      }
      useStore.getState().cancelQuotaResume('b')
      ok(useStore.getState().quotaResume?.a?.sessionId === 'a', '取消 B 不影响 A')
    } finally {
      useStore.getState().cancelQuotaResume('a')
      restore()
    }
  }

  // 3. answer-delivery & quota-resume-guard
  {
    const calls = { approvals: [], respond: [], abortRetry: 0, quota: 0, send: [] }
    const host = { pending: [], answerThrows: false, answerOk: true, respondResult: { ok: true }, respondThrows: false, windows: [] }
    const { useStore, restore } = await loadRendererStore({
      pendingApprovals: async () => host.pending,
      answerApproval: async (id) => { calls.approvals.push(id); if (host.answerThrows) throw new Error('ipc broke'); return { ok: host.answerOk } },
      respondUi: async (res) => { calls.respond.push(res); if (host.respondThrows) throw new Error('ipc broke'); return host.respondResult },
      quotaResume: async (action, sessionId) => {
        useStore.getState().applyPush({ ch: 'quota-resumes', payload: action === 'cancel' ? [] : [{ sessionId, armedAt: 1 }] })
        return true
      },
      providerQuota: async () => { calls.quota++; return { supported: true, windows: host.windows } },
      sources: { verifyFiles: async () => [{ sourceId: 'file:draft' }] },
      abortRetry: async () => { calls.abortRetry++; return { ok: true } },
      send: async (text) => { calls.send.push(text); return { ok: true } }
    })
    const shared = await compile('src/shared/quota-resume.ts', { platform: 'neutral' })
    const turns = await compile('src/shared/turns.ts', { platform: 'neutral' })
    try {
      const approval = (id, createdAt) => ({ id, createdAt, kind: 'tool', sessionId: 's1', title: id, detail: '', choices: ['once', 'deny'] })
      const reset = (over = {}) => useStore.setState({ approvals: [], notices: [], uiRequests: [], uiDrafts: {}, session: null, peekedSessionId: null, peekedPath: null, activeRunnerId: null, sessionRuntimes: {}, quotaResume: null, ...over })

      // C1 approvals
      reset({ approvals: [approval('a1', 1), approval('a2', 2)] })
      host.pending = [approval('a1', 1), approval('a2', 2)]; host.answerThrows = true
      const r1 = await useStore.getState().answerApproval('a1', 'once')
      ok(r1 === false && calls.approvals.length === 1 && useStore.getState().approvals.some((a) => a.id === 'a1') && useStore.getState().notices.some((n) => n.type === 'error'), '审批抛错恢复卡片并提示且不重试')
      host.answerThrows = false; host.answerOk = false; host.pending = []; calls.approvals = []
      reset({ approvals: [approval('a1', 1)] })
      ok((await useStore.getState().answerApproval('a1', 'once')) === false && calls.approvals.length === 1 && useStore.getState().approvals.length === 0, '主进程拒收且不在待审时不恢复卡片')
      host.answerOk = true; reset({ approvals: [approval('a1', 1)] })
      ok((await useStore.getState().answerApproval('a1', 'once')) === true && useStore.getState().approvals.length === 0, '审批送达后移除卡片')

      // C2 UI question
      const req = { id: 'q1', method: 'select', message: 'pick', options: ['a'] }
      reset({ uiRequests: [req], uiDrafts: { q1: 'answer text' } })
      host.respondResult = { ok: false, error: 'not delivered' }
      ok((await useStore.getState().answerUi({ id: 'q1', value: 'a' })) === false && calls.respond.length === 1 && useStore.getState().uiRequests.some((x) => x.id === 'q1') && useStore.getState().uiDrafts.q1 === 'answer text' && useStore.getState().notices.some((n) => n.type === 'error'), '提问未送达保留卡片与草稿')
      host.respondThrows = true; reset({ uiRequests: [req], uiDrafts: { q1: 'answer text' } })
      ok((await useStore.getState().answerUi({ id: 'q1', value: 'a' })) === false && useStore.getState().uiRequests.some((x) => x.id === 'q1'), '提问抛错保留卡片')
      host.respondThrows = false; host.respondResult = { ok: true }; reset({ uiRequests: [req], uiDrafts: { q1: 'answer text' } })
      ok((await useStore.getState().answerUi({ id: 'q1', value: 'a' })) === true && useStore.getState().uiRequests.length === 0 && !('q1' in useStore.getState().uiDrafts), '提问送达清除卡片与草稿')

      // A2 manual quota wait + quota-resume guard
      const blocked = [{ label: '5h', total: 100, used: 100, exceeded: true, resetAt: Date.now() + 3_600_000 }]
      reset({ session: { sessionId: 's1', model: { provider: 'p', id: 'm' } }, activeRunnerId: 'r1', runners: [{ id: 'r1', runId: 'r1', sessionId: 's1', sessionFile: 'C:/s/s1.jsonl', generation: 1, running: false }] })
      host.windows = blocked; calls.quota = 0; calls.abortRetry = 0
      useStore.getState().applyPush({ ch: 'quota-wait', payload: {} })
      ok(useStore.getState().quotaResume === null && calls.quota === 0, 'quota-wait 推送不自动武装')
      useStore.getState().applyPush({ ch: 'quota-wait', payload: { ifWindowFull: true } })
      for (let i = 0; i < 6; i++) await sleep(0)
      ok(useStore.getState().quotaResume === null && calls.abortRetry === 1, '窗口满停止自动重试但保持手动武装')
      ok((await useStore.getState().armQuotaResume()) === true && !!useStore.getState().quotaResume, '手动武装生效')
      useStore.getState().cancelQuotaResume()
      ok(useStore.getState().quotaResume === null, '取消后清空等待')
      useStore.getState().applyPush({ ch: 'quota-wait', payload: { ifWindowFull: true } })
      reset({ session: { sessionId: 's2', model: { provider: 'p', id: 'm' } }, activeRunnerId: 'r2', runners: [{ id: 'r2', runId: 'r2', sessionId: 's2', sessionFile: 'C:/s/s2.jsonl', generation: 2, running: true }] })
      await sleep(0)
      ok(calls.abortRetry === 1, 'A 查询额度期间切换到 B，不能终止 B 的重试')
      host.windows = [{ label: '5h', total: 100, used: 5 }]
      useStore.setState({ attachments: [{ kind: 'file', path: 'C:/draft.txt' }] })
      mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
      try {
        await useStore.getState().armQuotaResume()
        mock.timers.tick(6 * 60_000)
        await new Promise(resolve => setImmediate(resolve))
      } finally {
        mock.timers.reset()
      }
      ok(!calls.send.length && useStore.getState().session.sessionId === 's2', '渲染进程不重复发送、不切会话')
      ok(!useStore.getState().pendingSourceLinks.length && useStore.getState().attachments.length === 1, '续跑提示不关联未发送的草稿文件且保留附件')

      const now = 1_000_000, win = (used, resetAt) => [{ id: '5h', label: '5h', used, total: 100, resetAt }]
      const hold = shared.quotaHoldUntil(win(99, now + 3_600_000), now, 0)
      const low = shared.quotaHoldUntil(win(10, undefined), now, 0), low2 = shared.quotaHoldUntil(win(10, undefined), now, 2)
      ok(shared.decideQuotaResume(win(99, now + 3_600_000), now).ready && hold === now + 3_600_000 && !shared.decideQuotaResume(win(99, now + 3_600_000), now, hold).ready && shared.decideQuotaResume(win(99, now + 3_600_000), hold + 1, hold).ready && low2 - now === 4 * (low - now) && shared.quotaHoldUntil(win(10, undefined), now, 20) - now <= 3_600_000, 'quotaResume 99% hold 与指数退避规则正确')

      const usr = (id, text) => ({ id, role: 'user', text }), err = (id) => ({ id, role: 'assistant', text: '', error: '额度已用完' })
      const resume = '额度已恢复，请从上一轮中断的地方继续完成任务。'
      const out = turns.groupIntoTurns([usr('u1', '任务'), err('a1'), usr('h1', resume), err('a2'), usr('h2', resume), err('a3')])
      const viaProj = turns.createTurnProjector()([usr('u1', '任务'), err('a1'), usr('h1', resume), err('a2')])
      const kept = turns.groupIntoTurns([usr('u1', '任务'), err('a1'), usr('h1', resume), { id: 'a2', role: 'assistant', text: '继续' }])
      ok(out.length === 3 && out[2].errorMsgId === 'a3' && viaProj.length === 3 && viaProj[2].errorMsgId === 'a2' && kept.length === 4, '连续 429 折叠且续跑成功保留历史卡')
    } finally { restore() }
  }
})
