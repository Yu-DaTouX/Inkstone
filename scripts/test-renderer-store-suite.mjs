import { runSuite, deferred, sleep } from './lib/test-suite.mjs'
import { loadRendererStore } from './lib/store-test-fixture.mjs'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok) => {
  const { useStore, restore } = await loadRendererStore({})
  const copied = []
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async (text) => { copied.push(text) } } }, configurable: true })

  const get = useStore.getState
  const initial = get()
  const session = (id) => ({ sessionId: id, sessionFile: id, cwd: 'C:/fixture', isAgentRunning: false })
  const runner = (id, sessionId, generation) => ({ id, runId: id, sessionId, sessionFile: sessionId, generation, cwd: 'C:/fixture' })
  const fakeApi = (overrides) => ({
    getSettings: async () => ({}),
    getState: async () => session('A'),
    getMessages: async () => [],
    getStats: async () => null,
    refreshTodos: async () => [],
    cachedTitles: async () => ({}),
    manualTitles: async () => ({}),
    browser: { getState: async () => ({ open: false }) },
    piInfo: async () => null,
    pendingApprovals: async () => [],
    appUpdate: { status: async () => ({}) },
    resyncView: async () => undefined,
    pendingUiRequests: async () => [],
    ...overrides
  })
  const resetBoot = () => {
    useStore.setState(initial, true)
    for (const key of ['refreshSessions', 'reloadModels', 'loadZoom', 'reloadCommands', 'loadSubagents', 'syncRunners']) {
      useStore.setState({ [key]: async () => {} })
    }
  }

  try {
    for (const mode of ['complete', 'lost', 'replaced', 'append', 'file']) {
      resetBoot()
      const runtime = { runId: 'r1', sessionId: 'A', generation: 1 }
      const target = runner('r1', 'A', 1)
      const base = { id: 'one', role: 'user', text: 'first' }
      const tail = { id: 'two', role: 'assistant', text: 'last' }
      useStore.setState({ session: session('A'), activeRunnerId: 'r1', runners: [target] })
      const state = deferred()
      let reads = 0
      window.yan = fakeApi({ getState: () => state.promise, getMessages: async () => {
        reads++
        return mode === 'replaced' ? [tail] : [base]
      } })
      const starting = get().bootstrap()
      if (mode === 'file') useStore.setState({ session: { ...session('A'), sessionFile: 'copy' } })
      if (mode !== 'lost') get().applyPush({ ch: 'sync', runtime, payload: [base] })
      if (mode === 'replaced') useStore.setState({ runners: [{ ...target, generation: 2 }] })
      if (mode === 'append') get().applyPush({ ch: 'msg-add', runtime, payload: tail })
      if (mode === 'file') useStore.setState({ session: session('A') })
      state.resolve(session('A'))
      await starting
      assert.equal(reads, Number(mode === 'lost' || mode === 'replaced' || mode === 'file'), '启动仅在缺少同代全量时拉历史：' + mode)
      assert.deepEqual(get().messages.map(m => m.id), mode === 'replaced' ? ['two'] : mode === 'append' ? ['one', 'two'] : ['one'])
    }
    for (const mode of ['generation', 'full', 'duplicate']) {
      resetBoot()
      const runtime = { runId: 'r1', sessionId: 'A', generation: 1 }
      const target = runner('r1', 'A', 1)
      const current = { id: 'fresh', role: 'assistant', text: 'live' }
      useStore.setState({ session: session('A'), activeRunnerId: 'r1', runners: [target] })
      const wait = deferred()
      let reads = 0
      window.yan = fakeApi({ getMessages: () => { reads++; return wait.promise } })
      const gap = { ch: 'sync-delta', runtime, payload: { anchorId: 'missing', anchorIndex: 1, anchorSignature: 'x', messages: [] } }
      get().applyPush(gap)
      assert.equal(reads, 1)
      if (mode === 'generation') useStore.setState({ runners: [{ ...target, generation: 2 }], messages: [current] })
      if (mode === 'full') get().applyPush({ ch: 'sync', runtime, payload: [current] })
      if (mode === 'duplicate') get().applyPush({ ...gap, payload: { ...gap.payload } })
      wait.resolve([{ id: 'old', role: 'user', text: 'old' }])
      await sleep(0)
      assert.equal(reads, 1, '同一缺口只读一次')
      assert.deepEqual(get().messages.map(m => m.id), [mode === 'duplicate' ? 'old' : 'fresh'], '过期回退不得覆盖更新：' + mode)
    }
    const settledBoot = []
    for (const mode of ['missing', 'late', 'navigation']) {
      resetBoot()
      const runtime = { runId: 'r1', sessionId: 'A', generation: 1 }
      useStore.setState({ session: session('A'), activeRunnerId: 'r1', runners: [runner('r1', 'A', 1)] })
      const state = deferred(), entered = deferred(), release = deferred()
      const first = { id: 'one', role: 'user', text: 'first' }
      const latest = { id: 'two', role: 'assistant', text: 'live' }
      window.yan = fakeApi({ getState: () => state.promise, getMessages: async () => {
        entered.resolve()
        return release.promise
      } })
      const boot = get().bootstrap()
      if (mode === 'missing') {
        get().applyPush({ ch: 'sync', runtime, payload: [first] })
        get().applyPush({ ch: 'msg-update', runtime, payload: { id: 'two', patch: { text: 'live' } } })
        get().applyPush({ ch: 'state', runtime, payload: session('A') })
      }
      state.resolve(session('A'))
      if (mode !== 'missing') {
        await entered.promise
        if (mode === 'late') get().applyPush({ ch: 'sync', runtime, payload: [first, latest] })
        else useStore.setState({ session: session('B'), activeRunnerId: 'r2', runners: [runner('r2', 'B', 2)], messages: [latest] })
      }
      release.resolve(mode === 'missing' ? [first, latest] : [first])
      await boot
      settledBoot.push([mode, get().messages.at(-1)?.text, get().session.sessionId])
    }
    assert.deepEqual(settledBoot, [['missing', 'live', 'A'], ['late', 'live', 'A'], ['navigation', 'live', 'B']])
    // 1. bootstrap-guard
    {
      resetBoot()
      const wait = deferred()
      let resyncs = 0
      window.yan = fakeApi({ getMessages: () => wait.promise, resyncView: async () => { resyncs += 1 } })
      const pending = get().bootstrap()
      const caught = pending.then(() => null, (e) => e)
      await Promise.resolve()
      wait.reject(new Error('getMessages down'))
      assert.equal(await caught, null)
      assert.equal(get().bootstrapError, 'getMessages down')
      get().applyPush({ ch: 'tool', payload: { msgId: 'missing', call: { id: 'c1' } } })
      await sleep(450)
      ok(resyncs === 1, 'bootstrap 关键请求失败后释放闸门并允许重同步')
    }
    {
      resetBoot()
      window.yan = fakeApi({ getState: async () => { throw new Error('down') } })
      await get().bootstrap().catch(() => undefined)
      get().applyPush({ ch: 'msg-add', payload: { id: 'x', role: 'assistant', text: 'x' } })
      window.yan = fakeApi({ getMessages: async () => [{ id: 'fresh', role: 'user', text: 'fresh' }] })
      useStore.setState({ messages: [] })
      await get().bootstrap()
      ok(get().messages.map((m) => m.id).join() === 'fresh', '失败不遗留脏推送标记影响下次 bootstrap')
    }
    {
      resetBoot()
      const wait = deferred()
      window.yan = fakeApi({
        getSettings: () => wait.promise,
        getMessages: async () => [{ id: 'm1', role: 'user', text: 'hi' }, { id: 'm2', role: 'assistant', text: 'snapshot full text' }]
      })
      const pending = get().bootstrap()
      await Promise.resolve()
      get().applyPush({ ch: 'msg-add', payload: { id: 'm2', role: 'assistant', text: 'older push' } })
      get().applyPush({ ch: 'msg-add', payload: { id: 'm3', role: 'assistant', text: 'extra' } })
      wait.resolve({})
      await pending
      ok(get().messages.map((m) => m.id).join() === 'm1,m2,m3' && get().messages[1].text === 'snapshot full text', '同 id 保留快照内容并追加仅当前推送消息')
    }
    {
      resetBoot()
      window.yan = fakeApi({ getMessages: async () => [{ id: 'fresh', role: 'user', text: 'fresh' }] })
      useStore.setState({ messages: [{ id: 'stale', role: 'user', text: 'stale' }] })
      await get().bootstrap()
      ok(get().messages.map((m) => m.id).join() === 'fresh', '无推送时拉取列表直接替换旧消息')
    }
    {
      resetBoot()
      const first = deferred(), second = deferred()
      window.yan = fakeApi({ getSettings: () => first.promise })
      const p1 = get().bootstrap()
      await Promise.resolve()
      window.yan = fakeApi({ getSettings: () => second.promise })
      const p2 = get().bootstrap()
      await Promise.resolve()
      first.reject(new Error('first down'))
      await p1
      const err1 = get().bootstrapError
      get().applyPush({ ch: 'state', payload: { ...session('A'), isAgentRunning: true } })
      second.resolve({})
      await p2
      ok(err1 === 'first down' && get().session.isAgentRunning === true, '旧 bootstrap 失败不清除新 bootstrap 闸门')
    }

    // 2. renderer-async-ownership
    const viewDraft = (id) => useStore.setState({ session: session(id), peekedPath: null, peekedSessionId: null, attachments: [], runners: [], activeRunnerId: null })
    const file = { id: 'f', name: 'note', kind: 'file', path: 'C:/fixture/note', data: '', preview: '', size: 1, mimeType: 'text/plain' }
    {
      useStore.setState(initial, true); viewDraft('A')
      get().addAttachments([file])
      const paths = Array.from({ length: 21 }, (_, i) => 'C:/fixture/' + i)
      window.yan = { describeFiles: async values => values.map(path => ({ ...file, path, ok: true })) }
      await get().addFileRefPaths([file.path, ...paths])
      ok(get().attachments.length === 20 && get().attachments[0].id === file.id, '已有附件占用容量且保留在前')
      ok(get().notices.some(item => /\b20\b/.test(item.text) && /\b2\b/.test(item.text)), '提示附件上限和未附加的去重数量')
    }
    {
      useStore.setState(initial, true); viewDraft('A')
      const wait = deferred()
      window.yan = { describeFiles: () => wait.promise }
      const pending = get().addFileRefPaths([file.path])
      viewDraft('B')
      wait.resolve([{ ...file, ok: true }])
      await pending
      ok(get().attachments.length === 0 && get().sessionRuntimes.A.draftAttachments[0].path === file.path, 'describeFiles 归属原会话草稿')
    }
    {
      useStore.setState(initial, true); viewDraft('A')
      const wait = deferred(), owners = []
      window.yan = { pickImages: () => wait.promise, sources: { addImage: async (item) => owners.push(item.sessionId) } }
      const pending = get().pickImages()
      viewDraft('B')
      wait.resolve([{ ...file, id: 'image', kind: 'image', path: undefined, data: 'AAAA' }])
      await pending
      ok(get().attachments.length === 0 && owners.join() === 'A', 'pickImages 保留原会话来源归属')
    }
    {
      useStore.setState(initial, true); viewDraft('A')
      const wait = deferred(); let calls = 0
      useStore.setState({ pendingSends: [{ id: 'p', sessionId: 'A', text: 'task' }], send: async () => { calls++; return wait.promise } })
      const first = get().releaseSend('p', 'followUp'), second = get().releaseSend('p', 'steer')
      viewDraft('B'); wait.resolve(true); await Promise.all([first, second])
      ok(calls === 1 && get().pendingSends.length === 0, 'pendingSends 防重复释放并跨视图清理')
    }
    {
      resetBoot(); viewDraft('A')
      const wait = deferred()
      window.yan = fakeApi({ getSettings: () => wait.promise, getMessages: async () => [{ id: 'old', role: 'user', text: 'old' }] })
      const pending = get().bootstrap()
      await Promise.resolve()
      get().applyPush({ ch: 'state', payload: { ...session('A'), isAgentRunning: true } })
      get().applyPush({ ch: 'msg-add', payload: { id: 'new', role: 'assistant', text: 'new' } })
      wait.resolve({}); await pending
      ok(get().session.isAgentRunning === true && get().messages.map((m) => m.id).join() === 'old,new', 'bootstrap 不覆盖等待期间更新的 state/msg 推送')
    }

    // 3. session-command-renderer
    const viewCmd = (sessionId, runners, activeRunnerId) => useStore.setState({
      session: { sessionId, sessionFile: sessionId, cwd: 'C:/fixture', isAgentRunning: true },
      peekedPath: null, peekedSessionId: null, runners, activeRunnerId,
      messages: [{ id: `${sessionId}-m`, role: 'assistant', text: `local-${sessionId}` }]
    })
    const aborts = [], texts = [], retries = []
    useStore.setState(initial, true)
    useStore.setState({ syncRunners: async () => {} })
    window.yan = {
      abortBash: async (e) => { aborts.push(e) },
      lastAssistantText: async (e) => { texts.push(e); return `pi-${e.runId}` },
      abortRetry: async (e) => { retries.push(e); return { ok: true } }
    }
    viewCmd('A', [runner('r1', 'A', 5)], 'r1')
    await get().abortBash()
    ok(aborts.length === 1 && aborts[0].runId === 'r1' && aborts[0].generation === 5, 'abortBash 带视图 owner')
    aborts.length = 0
    viewCmd('B', [runner('r1', 'A', 5)], 'r1')
    await get().abortBash()
    ok(aborts.length === 0, '无实例视图不回退中止活动实例 bash')
    const waitSync = deferred()
    viewCmd('A', [runner('r1', 'A', 5)], 'r1')
    useStore.setState({ syncRunners: () => waitSync.promise })
    const pendingAbort = get().abortBash()
    await Promise.resolve()
    viewCmd('B', [runner('r1', 'A', 5)], 'r1')
    waitSync.resolve(); await pendingAbort
    ok(aborts.length === 0, '同步期间切换视图不发中止')

    useStore.setState({ syncRunners: async () => {} })
    viewCmd('A', [runner('r1', 'A', 5)], 'r1')
    await get().copyLastReply()
    ok(texts.length === 1 && texts[0].runId === 'r1' && texts[0].generation === 5 && copied.join() === 'pi-r1', 'copyLastReply 传视图 owner')
    texts.length = 0; copied.length = 0
    viewCmd('B', [runner('r1', 'A', 5)], 'r1')
    await get().copyLastReply()
    ok(texts.length === 0 && copied.join() === 'local-B', '无运行实例读本视图末条消息')
    texts.length = 0; copied.length = 0
    viewCmd('A', [runner('r1', 'A', 6)], 'r1')
    await get().copyLastReply()
    ok(texts.length === 1 && texts[0].generation === 6, 'runner 换代按新代次取回复')

    viewCmd('A', [runner('r1', 'A', 5)], 'r1')
    await get().abortRetry()
    ok(retries.length === 1 && retries[0].runId === 'r1' && retries[0].generation === 5, 'abortRetry 带视图 owner')
    retries.length = 0
    viewCmd('B', [runner('r1', 'A', 5)], 'r1')
    await get().abortRetry()
    ok(retries.length === 0, '无运行实例不停止活动实例重试')

    for (const next of ['t1', 't2']) {
      const quota = deferred(), queried = []
      const retrying = (taskId, provider) => {
        viewCmd('A', [{ ...runner('r1', 'A', 5), taskId, running: true }], 'r1')
        useStore.setState({ session: { ...get().session, taskId, model: { provider, id: 'fixture' },
          retry: { attempt: 1, maxAttempts: 3, delayMs: 5000, at: Date.now() } } })
      }
      retries.length = 0
      window.yan.providerQuota = provider => { queried.push(provider); return quota.promise }
      retrying('t1', 'p1')
      get().applyPush({ ch: 'quota-wait', runtime: { runId: 'r1', sessionId: 'A', generation: 5, taskId: 't1' }, payload: { ifWindowFull: true } })
      assert.deepEqual(queried, ['p1'])
      if (next === 't2') retrying('t2', 'p2')
      quota.resolve({ supported: true, windows: [{ used: 100, total: 100 }] })
      await new Promise(resolve => setImmediate(resolve))
      if (next === 't1') assert.equal(retries[0]?.taskId, 't1')
      ok(retries.length === (next === 't1' ? 1 : 0), next === 't1' ? '原轮额度满可停止重试' :
        '旧账号额度读完时同会话已经换轮，不能停止新任务重试', JSON.stringify(retries))
    }
  } finally {
    restore()
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav)
    else delete globalThis.navigator
  }
})
