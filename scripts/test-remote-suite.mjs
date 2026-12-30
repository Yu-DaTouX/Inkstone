import { runSuite } from './lib/test-suite.mjs'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, compile, { compileInline }) => {
  const { remoteSubagentRun, withDesktopTitles, remoteQueueOf } = await compile('src/main/remote-host.ts', { electron: true, external: ['@modelcontextprotocol/*'] })
  // 1. remoteSubagentRun interrupted/resumable projection
  {
    const base = { id: 'sub-1', task: '整理', status: 'cancelled', isolation: 'worktree', startedAt: 1, endedAt: 2, transcript: [], toolCalls: 0, review: 'pending' }
    const resumable = remoteSubagentRun({ ...base, endReason: 'interrupted', resumable: { ok: true } })
    const blocked = remoteSubagentRun({ ...base, endReason: 'interrupted', resumable: { ok: false, reason: '工作树已不在' } })
    const stopped = remoteSubagentRun({ ...base, endReason: 'stopped' })
    ok(resumable.endReason === 'interrupted' && resumable.resumable === true, '中断子代理可续接标记')
    ok(blocked.resumable === false && !JSON.stringify(blocked).includes('工作树已不在'), '不可续接时不泄露内部原因')
    ok(stopped.endReason === 'stopped' && !('resumable' in stopped), '无续接判定不凭空加标记')
  }

  // 2. withDesktopTitles & remoteQueueOf
  {
    const list = [
      { id: 'a', title: '第一句原话', named: false },
      { id: 'b', title: 'pi 会话名', named: true },
      { id: 'c', title: '第一句原话', named: false },
      { id: 'd', title: '没有任何标题记录', named: false }
    ]
    const out = withDesktopTitles(list, { a: '手动改的名', c: '  ' }, { a: 'AI 标题', b: 'AI 标题 b', c: 'AI 标题 c' })
    ok(out[0].title === '手动改的名' && out[0].named === true && out[1].title === 'AI 标题 b' && out[2].title === 'AI 标题 c' && out[2].named === false && out[3] === list[3] && list[0].title === '第一句原话', '远程标题优先级与不可变性正确')
    const q = remoteQueueOf({ steering: ['插一句'], followUp: ['<subagent-notification id="x" status="done">\n…', 'x'.repeat(600), ...Array.from({ length: 30 }, (_, i) => `第 ${i}`)] })
    const withItems = remoteQueueOf(null, { steering: [], followUp: Array.from({ length: 21 }, (_, i) => ({ id: `q-${i}`, text: '', images: [{ data: 'a' }] })) })
    ok(remoteQueueOf(null) === undefined && remoteQueueOf({ steering: [], followUp: ['  '] }) === undefined && q.steering[0] === '插一句' && !q.followUp.some((t) => t.startsWith('<subagent-notification')) && q.followUp[0].length === 501 && q.followUp.length === 20 && q.total === 32 && withItems.total === 21 && withItems.items.followUp.length === 20, '远程队列过滤通知、截断、20条上限与纯图片计数正确')
  }

  // 3. registerRemoteIpc resetIdentity
  {
    const { registerRemoteIpc } = await compile('src/main/ipc/remote-ipc.ts')
    const handlers = {}
    let calls = 0, failure
    const access = { resetIdentity: async () => { calls++; if (failure) throw new Error(failure); return { revokedDevices: 3, hostFingerprint: 'ABCD-EF01-2345-6789' } } }
    registerRemoteIpc({ handle: (ch, fn) => { handlers[ch] = fn } }, { access: () => access, ensureStarted: async () => {}, saveSettings: async (r) => ({ remoteAccess: r }) })
    const reset = await handlers['yan:remote:resetIdentity']()
    failure = 'disk full'
    const failed = await handlers['yan:remote:resetIdentity']()
    ok(reset.ok === true && reset.revokedDevices === 3 && reset.hostFingerprint === 'ABCD-EF01-2345-6789' && calls === 2 && failed.ok === false && /disk full/.test(failed.error ?? ''), '整体身份重置 IPC 透传成功与失败')

    // A2 F10: sshRetry 异步错误要接住并记日志，不产生 unhandledRejection
    const rejections = []
    const logged = []
    const onRejection = (reason) => rejections.push(reason)
    const origError = console.error
    process.on('unhandledRejection', onRejection)
    console.error = (...args) => logged.push(args)
    try {
      access.runSshSetup = async () => { throw new Error('devices.json corrupt') }
      access.status = async () => ({ running: false })
      await handlers['yan:remote:sshRetry']('dev-1')
      await new Promise((r) => setTimeout(r, 20))
      ok(rejections.length === 0, 'sshRetry 异步失败不产生 unhandledRejection')
      ok(logged.some((args) => args.some((item) => String(item).includes('sshRetry') || String(item).includes('devices.json corrupt'))), 'sshRetry 异步失败记录错误日志')
    } finally {
      process.off('unhandledRejection', onRejection)
      console.error = origError
    }
  }

  // 4. RemotePushCoalescer
  {
    const { RemotePushCoalescer, REMOTE_COALESCE_CHANNELS, REMOTE_COALESCE_INTERVAL_MS } = await compile('src/main/remote-push-coalesce.ts')
    const sent = [], timers = []
    const schedule = (run, ms) => { const e = { run, ms, cancelled: false }; timers.push(e); return () => { e.cancelled = true } }
    const tick = () => { const due = timers.filter((t) => !t.cancelled); timers.length = 0; for (const t of due) t.run() }
    assert.deepEqual([...REMOTE_COALESCE_CHANNELS].sort(), ['queue', 'runners', 'stats', 'terminal-jobs'])
    assert.equal(REMOTE_COALESCE_INTERVAL_MS, 250)
    const c = new RemotePushCoalescer((m) => sent.push(m), 250, schedule)
    c.push({ ch: 'queue', payload: { steering: [{ id: 'a' }], followUp: [] } })
    c.push({ ch: 'queue', payload: { steering: [{ id: 'a' }, { id: 'b' }], followUp: [] } })
    c.push({ ch: 'runners', payload: [{ id: 'r1' }] })
    ok(sent.length === 0 && timers.filter((t) => !t.cancelled).length === 1, '合并窗口内不立即发送且共用定时器')
    tick()
    ok(sent.map((m) => m.ch).join() === 'queue,runners' && sent[0].payload.steering.length === 2, '同频道发最新并保序')
    sent.length = 0
    c.push({ ch: 'state', payload: { sessionId: 's1', isStreaming: false } })
    ok(sent.length === 1 && sent[0].ch === 'state', '非合并频道立即发送')
    sent.length = 0
    c.push({ ch: 'queue', payload: { steering: [], followUp: [] } })
    c.push({ ch: 'msg-add', payload: { id: 'm1' } })
    ok(sent.map((m) => m.ch).join() === 'queue,msg-add' && timers.filter((t) => !t.cancelled).length === 0, '非合并事件先冲出待发快照')
    sent.length = 0
    c.push({ ch: 'stats', payload: { turns: 1 } }); c.dispose(); tick()
    ok(sent.length === 0, 'dispose 丢弃未发快照')
    c.push({ ch: 'stats', payload: { tokens: 1 }, runtime: { sessionId: 'a' } })
    c.push({ ch: 'stats', payload: { tokens: 2 }, runtime: { sessionId: 'b' } })
    c.push({ ch: 'stats', payload: { tokens: 3 }, runtime: { sessionId: 'a' } })
    c.flush()
    ok(sent.map((m) => m.payload.tokens).join() === '3,2', '不同会话快照互不覆盖')
    const imm = new RemotePushCoalescer((m) => sent.push(m), 250, schedule)
    sent.length = 0; imm.push({ ch: 'queue', payload: { steering: [], followUp: [] } }); imm.flush(); imm.flush(); imm.dispose()
    ok(sent.length === 1, 'flush 幂等')
  }

  // 5. web-remote composer-drafts
  {
    const { changeDraft, draftKey, finishSend, moveDraft } = await compile('src/web-remote/src/api/composer-drafts.ts')
    const first = draftKey(null), chat = draftKey('s1'), answer = draftKey('s1', 'question'), other = draftKey('s2')
    const sent = { text: '第一行\n第二行', images: [{ mimeType: 'image/png', data: 'example' }] }
    let drafts = moveDraft(changeDraft(new Map(), first, () => ({ ...sent, sending: true })), first, chat)
    drafts = changeDraft(drafts, chat, (d) => finishSend(d, sent, false))
    assert.deepEqual(drafts.get(chat), { ...sent, sending: false })
    drafts = changeDraft(changeDraft(drafts, answer, (d) => ({ ...d, text: '只回答问题' })), other, (d) => ({ ...d, text: '另一个会话' }))
    const before = drafts
    drafts = changeDraft(changeDraft(drafts, chat, (d) => ({ ...d, text: '新输入' })), chat, (d) => finishSend(d, sent, true))
    assert.equal(before.get(chat).text, sent.text)
    drafts = changeDraft(drafts, answer, (d) => finishSend(d, d, true))
    ok(!drafts.has(first) && drafts.get(chat).text === '新输入' && drafts.get(chat).images.length === 0 && !drafts.has(answer) && drafts.get(other).text === '另一个会话' && drafts.size === 2, '移动网页草稿隔离、首发迁移、失败保留与迟到回执正确')
  }

  // 6. web-remote conversation & model picker helpers
  {
    const { assistantRows, modelLabel, modelKey, sortByProviderThenNewest, buildGroupedEntries, rankModelPickerSearch } = await compileInline(`
      export * from './src/web-remote/src/components/message-turns'
      export * from './src/shared/model-selection'
      export * from './src/shared/model-picker-groups'
      export * from './src/shared/model-picker-search'
    `)
    const step = { role: 'assistant', id: 's', toolCalls: [{ id: 'c1', imageIndexes: [1] }], model: 'p/gpt-6' }
    const next = { role: 'assistant', id: 't', toolCalls: [{ id: 'c2' }], text: '进度' }
    const answer = { role: 'assistant', id: 'r', text: '完成' }
    const receipts = assistantRows([step, next, answer])
    ok([...receipts.keys()].join() === 'r' && receipts.get('r').toolCalls.map((c) => c.id).join() === 'c1,c2' && receipts.get('r').model === step.model && answer.toolCalls === undefined, '同一轮只展示一份回执且不污染原始消息')
    ok([...assistantRows([step, { role: 'user', id: 'u' }, answer]).keys()].join() === 's,r' && [...assistantRows([{ ...step, error: '失败' }, answer]).keys()].join() === 's,r' && [...assistantRows([answer, { ...answer, id: 'r2' }]).keys()].join() === 'r,r2', '用户消息/错误/连续正文拆分回执')
    const models = sortByProviderThenNewest([{ provider: 'other', id: 'gpt-6', name: '另一个模型' }, ...[4, 5, 6, 7].map((n) => ({ provider: 'p', id: `gpt-${n}`, name: `GPT ${n}` }))], ['p'])
    const grouped = (exp) => buildGroupedEntries({ models: models.slice(0, 4).map((m) => ({ ...m, slug: m.id, instanceDisplayName: m.provider })), isFavorite: (m) => m.id === 'gpt-4', isActive: (m) => m.id === 'gpt-6', legacyExpanded: exp, favoritesLabel: '收藏', othersLabel: '其他' })
    const found = rankModelPickerSearch(models, 'other gpt-6', (m) => ({ name: m.name, shortName: m.id, providerDisplayName: m.provider, driverKind: m.provider }))
    ok(models.map((m) => m.id).join() === 'gpt-7,gpt-6,gpt-5,gpt-4,gpt-6' && modelLabel(step, models) === 'GPT 6' && modelLabel({ provider: 'other', model: 'gpt-6' }, models) === '另一个模型' && modelKey(models[1]) !== modelKey(models.at(-1)) && grouped(false).map((e) => e.model?.slug ?? e.kind).join() === 'gpt-4,gpt-7,gpt-6,legacy' && grouped(true).at(-1).model.slug === 'gpt-5' && found.length === 1 && found[0] === models.at(-1), '模型排序、标签、分组与跨服务商搜索正确')
  }

  // 7. web-remote native app detection & pair scanner
  {
    const mod = await compileInline(
      "export { isNativeApp, pairScanner, scanPairingCode } from './src/web-remote/src/api/native'\nexport { getPushSupportState, disableWebPush } from './src/web-remote/src/api/push'",
      { alias: { '@shared': `${process.cwd()}/src/shared` } }
    )
    const hadWindow = 'window' in globalThis, prevWin = globalThis.window
    try {
      delete globalThis.window
      ok(!mod.isNativeApp() && mod.pairScanner() === null, '无 window 不算 App')
      globalThis.window = { Capacitor: { isNativePlatform: () => false } }
      ok(!mod.isNativeApp(), 'Capacitor 网页模式不算 App')
      const cap = { isNativePlatform: () => true, getPlatform: () => 'android' }
      globalThis.window = { Capacitor: cap }
      ok(mod.isNativeApp() && (await mod.getPushSupportState()) === 'native-app' && mod.pairScanner() === null, '套壳 App 推送状态为 native-app 且缺插件返回 null')
      const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
      try {
        let removed = 0
        const sub = { endpoint: 'https://example.invalid/push-a', options: { applicationServerKey: Uint8Array.of(1).buffer }, unsubscribe: async () => { removed++ } }
        const manager = { getSubscription: async () => sub }
        Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { serviceWorker: { getRegistration: async () => ({ pushManager: manager }) } } })
        const endpointHash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sub.endpoint))).toString('hex')
        const requests = []
        const client = (publicKey, hash) => ({ pushRegistration: async () => ({ publicKey, endpointHash: hash }), pushUnsubscribe: async endpoint => { requests.push(endpoint) } })
        await mod.disableWebPush(client('Ag', undefined))
        await mod.disableWebPush(client('AQ', 'another-endpoint'))
        ok(removed === 0 && requests.length === 0, '解绑其他电脑或同密钥不同设备不取消当前浏览器订阅')
        await mod.disableWebPush(client('AQ', endpointHash))
        ok(removed === 1 && requests.length === 1 && requests[0] === sub.endpoint, '解绑订阅所属电脑才取消浏览器订阅')
      } finally {
        if (saved) Object.defineProperty(globalThis, 'navigator', saved)
        else delete globalThis.navigator
      }
      const scanner = { scan: async () => ({ text: 'test-pairing-payload' }) }
      cap.Plugins = { InkstonePairScanner: scanner }
      ok(mod.pairScanner() === scanner && (await mod.scanPairingCode(scanner)).text === 'test-pairing-payload', '安卓扫码桥正常返回')
      scanner.scan = async () => ({})
      const cancelled = await mod.scanPairingCode(scanner)
      scanner.scan = async () => { throw Object.assign(new Error('sensitive'), { code: 'PERMISSION_DENIED' }) }
      const denied = await mod.scanPairingCode(scanner)
      scanner.scan = async () => { throw new Error('sensitive') }
      const unavailable = await mod.scanPairingCode(scanner)
      cap.getPlatform = () => 'ios'
      const iosScanner = mod.pairScanner()
      ok(cancelled.kind === 'cancelled' && denied.kind === 'denied' && JSON.stringify(unavailable) === '{"kind":"unavailable"}' && iosScanner === null, '扫码取消/拒权/异常脱敏与 iOS 隔离正确')
    } finally {
      if (hadWindow) globalThis.window = prevWin
      else delete globalThis.window
    }
  }

  // 8. remote web preferences via settings-ipc
  {
    const mocks = {
      electron: 'app dialog session shell',
      '../pi-runtime-prefs': 'readPiNativeSettings readPiRuntimePrefs writePiNativeSettings',
      '../net/pinned-network': 'pinnedGuardStatus pinnedRoutingStatus',
      '../storage-move': 'cancelStorageMove scheduleStorageMove storageInfo storageSize syncFolderService trashOldStorageCopy',
      '../login-startup': 'loginStartup',
      '../session-speed': 'setSessionSpeed'
    }
    const modules = Object.fromEntries(Object.entries(mocks).map(([p, names]) => [p, names.split(' ').map((n) => `export const ${n} = () => { throw Error('Unexpected ${n}') }`).join('\n')]))
    modules['../settings'] = `let state={permissionMode:'danger',guardOutsideWrites:true,responseDetail:'standard',projects:[{cwd:'private'}],remoteAccess:{enabled:true}};export const getSettings=async()=>state;export const patchSettings=async p=>state={...state,...p};export const validateRendererSettingsPatch=r=>r;export const updateSettings=async fn=>patchSettings(fn(state))`
    modules['../computer-use'] = `export const computerUseModeTightens=(f,t)=>f!=='danger'&&t==='danger';export const computerUseStopSync=r=>r;export const refreshComputerUseEntry=async()=>true`
    const { registerSettingsIpc } = await compile('src/main/ipc/settings-ipc.ts', {
      plugins: [{ name: 'iso-prefs', setup(b) {
        b.onResolve({ filter: /.*/ }, (a) => Object.hasOwn(modules, a.path) ? { path: a.path, namespace: 'fixture' } : undefined)
        b.onLoad({ filter: /.*/, namespace: 'fixture' }, (a) => ({ contents: modules[a.path] }))
      } }]
    })
    const handlers = new Map(), pushes = [], reloads = [], details = []
    let awakeSyncs = 0
    const remote = registerSettingsIpc({ handle: (n, fn) => handlers.set(n, fn) }, {
      refreshPackageProjectRoots() {}, push: (m) => pushes.push(m),
      runners: () => ({ reloadMcpServers: async (r) => reloads.push(r) }),
      syncKeepAwake: async () => { awakeSyncs++ },
      setResponseDetail: (v) => details.push(v), reportMainError: (_, e) => { throw e }
    })
    const widen = { key: 'permissionMode', expected: 'danger', value: 'all' }
    for (const bad of [widen, { ...widen, confirmed: true, remoteAccess: {} }, { key: 'guardOutsideWrites', expected: true, value: false }, { key: 'guardAllowRoots', expected: false, value: true, confirmed: true }, { key: '__proto__', expected: false, value: true }, { key: 'checkpointsEnabled', expected: true, value: 'false' }]) {
      assert.equal((await remote(bad)).status, 400)
    }
    assert.equal((await remote()).data.keepAwake, false)
    assert.equal((await remote({ key: 'keepAwake', expected: false, value: true })).data.keepAwake, true)
    assert.equal(awakeSyncs, 1)
    const opened = await remote({ ...widen, confirmed: true })
    assert.equal(opened.data.permissionMode, 'all')
    assert.deepEqual(pushes.at(-1), { ch: 'remote-preferences', payload: opened.data })
    assert.equal('projects' in opened.data || 'remoteAccess' in opened.data, false)
    assert.equal((await remote({ ...widen, confirmed: true })).code, 'settings_changed')
    assert.equal((await remote({ key: 'permissionMode', expected: 'all', value: 'open' })).status, 400)
    assert.equal((await remote({ key: 'permissionMode', expected: 'all', value: 'open', confirmed: true })).data.permissionMode, 'open')
    assert.equal((await remote({ key: 'permissionMode', expected: 'open', value: 'all' })).data.permissionMode, 'all')
    assert.equal((await remote({ key: 'permissionMode', expected: 'all', value: 'danger' })).data.permissionMode, 'danger')
    const patch = handlers.get('yan:patchSettings')
    const first = 'openai-codex-1-' + 'a'.repeat(24)
    const second = 'openai-codex-2-' + 'b'.repeat(24)
    await patch({ codexBadges: { [first]: { text: '工', color: 'blue' } } })
    const saved = await patch({ codexBadges: { [second]: { text: 'AB', color: 'green' } }, keepAwake: false })
    assert.equal((await remote()).data.keepAwake, false)
    assert.equal(awakeSyncs, 2)
    assert.deepEqual(Object.keys(saved.codexBadges), [first, second])
    assert.deepEqual(pushes.at(-1), { ch: 'codex-badges-changed', payload: null })
    assert.equal((await remote()).data.codexBadges, undefined)
    await patch({ responseDetail: 'brief' })
    ok(reloads.includes('tightened') && (await remote({ key: 'responseDetail', expected: 'standard', value: 'detailed' })).status === 409 && (await remote()).data.responseDetail === 'brief' && (await remote({ key: 'responseDetail', expected: 'brief', value: 'detailed' })).ok && details.join() === 'brief,detailed', '远程偏好权限确认、乐观锁与副作用分派正确')
  }
})
