import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { readFile } from 'node:fs/promises'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { parseHTML } from 'linkedom'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, _, { compileInline }) => {
  const { App, Sidebar, RemoteClient, RemoteHttpError, RelayTunnel, saveConnections } = await compileInline(`
    export { App } from './src/web-remote/src/App'
    export { Sidebar } from './src/web-remote/src/components/Sidebar'
    export { RemoteClient, RemoteHttpError } from './src/web-remote/src/api/client'
    export { RelayTunnel } from './src/web-remote/src/api/tunnel'
    export { saveConnections } from './src/web-remote/src/api/storage'
  `, { packages: 'external', jsx: 'automatic', alias: {
    '@icons': `${process.cwd()}/src/renderer/src/ui/icons.tsx`, '@coss': `${process.cwd()}/src/renderer/src/ui-coss`,
    '@shared': `${process.cwd()}/src/shared`, '@design': `${process.cwd()}/src/renderer/src/design`
  } })
  // 使用宿主真实的退出回调和推送路由；只替换进程、实例登记表和窗口。
  const agentSource = await readFile('src/main/agent.ts', 'utf8')
  const mainSource = await readFile('src/main/index.ts', 'utf8')
  const exitHandler = agentSource.match(/^    rpc\.on\('exit',[\s\S]*?^    \}\)/m)[0]
  const route = mainSource.match(/^function pushFrom\([\s\S]*?^\}/m)[0]
  const { crash } = await compileInline(`
    import { AgentController } from './src/main/agent'
    import { configureRemoteHost, remotePushPayload } from './src/main/remote-host'
    export function crash(mode) {
      const frames = [], runtime = { runId: 'retry', sessionId: 's', generation: 1 }
      const noop = () => {}, primaryRestoring = false, refreshTrayMenu = noop
      const piPackageActivation = { request: noop }, isolation = { scheduleRefresh: noop }
      const runners = { runtimeOf: () => runtime, agentOf: () => ctl, noteActivity: noop, noteStateChange: noop }
      configureRemoteHost({ runners: () => runners, win: () => null })
      const push = msg => frames.push({ channel: msg.ch, payload: remotePushPayload(msg.ch, msg.payload), runtime })
      const pushRunners = () => push({ ch: 'runners', payload: [{
        ...runtime, id: runtime.runId, conn: ctl.getConn().state, cwd: 'work', running: ctl.getState().isAgentRunning
      }] })
      ${route}
      const ctl = new AgentController({ cwd: process.cwd(), push: msg => pushFrom('retry', msg) })
      let exit
      const rpc = ctl.rpc = { on: (_, fn) => { exit = fn } }
      ctl.conn = 'ready'
      ctl.startupReady = true
      ctl.state = { sessionId: 's', cwd: 'work', isAgentRunning: false, isStreaming: false }
      if (mode !== 'idle') ctl.handleEvent({ type: 'agent_start' })
      if (mode === 'retry') ctl.setRetryRun({ attempt: 1, maxAttempts: 3, at: 1, delayMs: 1000 })
      const taskId = ctl.getState().taskId
      frames.length = 0
      const logMainEvent = noop, pick = zh => zh, EMPTY_COMPACTION_STATE = {}
      function bind() {
        let exited = false, handshakeTiming
        ${exitHandler}
      }
      bind.call(ctl)
      exit(1)
      if (mode === 'short') exit(1)
      return { frames, taskId, retry: ctl.getState().retry }
    }
  `, { electron: true, external: ['@modelcontextprotocol/*'] })
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>')
  const storage = new Map()
  Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true, CSS: { escape: String },
    ResizeObserver: class { observe() {} disconnect() {} }, requestAnimationFrame: fn => setTimeout(fn, 16), cancelAnimationFrame: clearTimeout,
    localStorage: { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) }
  })
  Object.assign(window, { location: new URL('http://127.0.0.1/?session=s'), innerWidth: 390, innerHeight: 844,
    matchMedia: () => ({ matches: false }), getComputedStyle: () => ({ backgroundColor: '' }), history: { pushState() {}, replaceState() {} } })
  for (const fn of ['scrollTo', 'scrollIntoView', 'showModal', 'close']) window.HTMLElement.prototype[fn] = () => {}
  const network = new window.EventTarget()
  Object.defineProperty(navigator, 'connection', { value: network, configurable: true })
  const connection = { id: 'pc', deviceId: 'd', token: 't', relay: { hostKey: 'h', clientKey: 'c' } }
  saveConnections([connection])
  let probes = 0, outline, sse, snapshotReads = 0, questionReads = 0, writes = 0, pages = 0, questions = [], lateQuestions, receipt = 'accepted', runners = [], state = null, aborts = []
  let sessionsList = [{ id: 's', title: '测试会话', updatedAt: Date.now() }]
  let unreadSessions = undefined
  let pendingSnapshot = null, lateHistory = null, historyUnreadRuns = undefined
  let messages = [{ id: 'm', role: 'user', text: '初始消息' }]
  const tunnel = RelayTunnel.for(connection.relay)
  tunnel.checkNetwork = () => probes++
  tunnel.stream = (path, headers, h) => { sse = h; return () => h.onEnd() }
  RemoteClient.prototype.call = async (action, args) => {
    switch (action) {
      case 'status':
        snapshotReads++
        if (pendingSnapshot) return pendingSnapshot.promise
        return { sessions: sessionsList, questions, runners, ...(unreadSessions ? { unreadSessions } : {}) }
      case 'questions':
        questionReads++
        return lateQuestions?.promise ?? { questions }
      case 'run.abort':
        aborts.push(args)
        return { runId: args.runId }
      case 'session.seen':
        return {}
      case 'session.history':
        if (lateHistory) return lateHistory.promise
        if (args.before) {
          assert.equal(args.before, args.outlineOnly || outline ? 'm' : 'old')
          if (args.outlineOnly) return { messages: [{ id: 'old', role: 'user', text: '更早消息' }] }
          if (outline) return outline.promise
          if (++pages === 1) throw new RemoteHttpError(0, 'offline')
          return { messages: [{ id: 'first', role: 'user', text: '最初一条' }] }
        }
        return { messages, state, ...(historyUnreadRuns ? { unreadRunIds: historyUnreadRuns } : {}), hasMore: true, nextBefore: 'm' }
      case 'session.send':
        writes++
        if (receipt === 'accepted') messages = [...messages, { id: 'sent', role: 'user', text: args.text }]
        throw new RemoteHttpError(0, 'offline')
      case 'session.receipt': return { state: receipt }
      default: return { runs: [], jobs: [], models: [] }
    }
  }
  const clock = mock.timers
  clock.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: Date.now() })
  const root = createRoot(document.getElementById('root'))
  const box = () => document.querySelector('textarea')
  const type = value => act(async () => {
    const input = box()
    input.value = value
    input[Object.keys(input).find(k => k.startsWith('__reactProps'))].onChange({ target: input, currentTarget: input })
  })
  const submit = () => act(async () => document.querySelector('[data-testid="remote-composer-send"]').click())
  const reconnect = async () => {
    await act(async () => sse.onEnd())
    await act(async () => { window.dispatchEvent(new window.Event('online')); sse.onStart(200) })
  }
  try {
    await act(async () => root.render(React.createElement(App)))
    await act(async () => sse.onStart(200))
    questions = [{ id: 'other', sessionId: 'other', method: 'input', title: '其他问题' }]
    await reconnect()
    const pending = () => document.body.textContent.includes('其他会话有 1 项等待确认')
    assert.ok(pending())
    await act(async () => sse.onEnd())
    await act(async () => clock.tick(900))
    assert.ok(pending(), '短断线保留待确认横幅')
    questions = []
    await act(async () => { window.dispatchEvent(new window.Event('online')); sse.onStart(200) })
    await type('电脑已接收'); await submit(); await reconnect()
    ok(!box().value && writes === 1 && document.body.textContent.includes('电脑已接收'), '回执丢失重连后只清掉已接收的消息，不重发')
    receipt = 'pending'
    await type('待核对'); await submit(); await reconnect()
    ok(box().value === '待核对' && writes === 2, '结果未知不自动发送，不清空原文')
    receipt = 'accepted'
    messages = [...messages, { id: 'later', role: 'user', text: '待核对' }]
    await act(async () => clock.tick(2000))
    ok(document.body.textContent.includes('待核对') && !box().value && writes === 2, '重连时电脑仍在处理，稍后查到已接收也能清稿')
    receipt = 'pending'
    await type('第二份'); await submit(); await reconnect()
    await type('新草稿')
    receipt = 'accepted'
    await act(async () => clock.tick(2000))
    await reconnect()
    ok(box().value === '新草稿' && writes === 3, '迟到回执不清除用户修改')
    questions = [{ id: 'approval', sessionId: 's', title: '审批事项', sensitive: true, method: 'confirm', message: '操作' },
      { id: 'ask', sessionId: 's', method: 'input', title: '待回答问题' }]
    await reconnect()
    ok(document.querySelector('[data-testid="remote-approval-card"]') && box().getAttribute('aria-label') === '回答', '离线新增的审批和提问均显示')
    lateQuestions = Promise.withResolvers()
    await act(async () => sse.onChunk('data: {"seq":1,"channel":"ui-request"}\n\n'))
    const stale = questions
    questions = []
    await reconnect()
    await act(async () => lateQuestions.resolve({ questions: stale }))
    ok(!document.querySelector('[data-testid="remote-ask-dock"]'), '旧列表迟到不能恢复过期或已被其他端回答的卡片')
    const previous = snapshotReads
    await act(async () => { document.visibilityState = 'visible'; window.dispatchEvent(Object.assign(new window.Event('pageshow'), { persisted: true })) })
    ok(snapshotReads === previous + 1, '从前进后退缓存恢复补读快照')
    await act(async () => { clock.tick(500); document.dispatchEvent(new window.Event('resume')) })
    await act(async () => { document.visibilityState = 'hidden'; document.dispatchEvent(new window.Event('visibilitychange')) })
    await act(async () => { document.visibilityState = 'visible'; document.dispatchEvent(new window.Event('visibilitychange')) })
    ok(snapshotReads === previous + 3, '页面解冻、回前台分别补读，退后台不触发')
    const beforeWake = probes
    await act(async () => { network.dispatchEvent(new window.Event('change')) })
    ok(probes === beforeWake + 1, '网络类型切换触发探活')
    const beforeRestore = snapshotReads
    await act(async () => {
      clock.tick(500)
      document.dispatchEvent(new window.Event('resume'))
      document.dispatchEvent(new window.Event('visibilitychange'))
      window.dispatchEvent(Object.assign(new window.Event('pageshow'), { persisted: true }))
    })
    ok(snapshotReads === beforeRestore + 1, '同一次恢复的多个通知只补读一次', snapshotReads - beforeRestore)
    outline = Promise.withResolvers()
    await act(async () => document.querySelector('[data-testid="remote-more"]').click())
    await act(async () => [...document.querySelectorAll('button')].find(b => b.textContent.includes('会话大纲')).click())
    await act(async () => document.querySelector('.rw-outline-text').click())
    await act(async () => sse.onChunk('data: {"seq":2,"channel":"msg-add","payload":{"id":"live","role":"user","text":"新到消息"}}\n\n'))
    await act(async () => outline.resolve({ messages: [{ id: 'old', role: 'user', text: '更早消息' }], hasMore: true, nextBefore: 'old' }))
    ok(document.body.textContent.includes('新到消息'), '大纲定位读旧页不覆盖实时尾部')
    outline = null
    await act(async () => document.querySelector('.rw-load-more').click())
    await act(async () => clock.tick(500))
    ok(pages === 2 && document.body.textContent.includes('最初一条'), '翻页断线按原游标补读一次')

    // 独立压缩与自动重试等待：首页/侧栏标忙、停止按钮真正发送 run.abort、会话菜单禁用压缩和归档
    await type('')
    for (const [label, runner, nextState] of [
      ['独立压缩', { id: 'r1', runId: 'r1', sessionId: 's', running: false, compacting: true }, { isStreaming: true, isCompacting: true }],
      ['自动重试', { id: 'r2', runId: 'r2', sessionId: 's', running: false, retry: { attempt: 1, maxAttempts: 3 } }, { isStreaming: false, isAgentRunning: false }]
    ]) {
      runners = [runner]
      state = nextState
      aborts = []
      await reconnect()
      const row = document.querySelector('[data-testid="remote-home-row"]')
      ok(row?.getAttribute('data-mark') === 'running', `${label}时首页应标为运行中`)
      const stopBtn = document.querySelector('.t3-stop')
      ok(!!stopBtn, `${label}时应显示停止按钮`)
      await act(async () => stopBtn.click())
      assert.deepEqual(aborts, [{ runId: runner.runId }], `${label}时点击停止应发出 run.abort`)
      await act(async () => document.querySelector('[data-testid="remote-more"]').click())
      const buttons = [...document.querySelectorAll('button')]
      ok(buttons.find(b => b.textContent.includes('压缩上下文'))?.disabled, `${label}时禁用压缩上下文`)
      ok(buttons.find(b => b.textContent.includes('归档'))?.disabled, `${label}时禁用归档`)
      await act(async () => document.querySelector('[aria-label="关闭"]')?.click())
    }
    runners = [{ id: 'r3', runId: 'r3', sessionId: 's', running: false, waiting: true }]
    state = { isStreaming: false, isAgentRunning: false }
    await reconnect()
    await act(async () => document.querySelector('[data-testid="remote-more"]').click())
    {
      const buttons = [...document.querySelectorAll('button')]
      ok(buttons.find(b => b.textContent.includes('压缩上下文'))?.disabled && buttons.find(b => b.textContent.includes('归档'))?.disabled, '等待输入时禁用压缩和归档')
      await act(async () => document.querySelector('[aria-label="关闭"]')?.click())
    }
    runners = []
    state = null

    // 第 6 条：ui-deadline 刷新提问列表；脱敏 session-title 刷新标题；未读数与快照竞态对齐桌面端
    {
      const qBefore = questionReads
      await act(async () => sse.onChunk('data: {"seq":3,"channel":"ui-deadline","payload":{}}\n\n'))
      ok(questionReads === qBefore + 1, 'ui-deadline 应触发重读提问列表', questionReads - qBefore)

      sessionsList = [
        { id: 's', title: '自动生成的新标题', updatedAt: Date.now() },
        { id: 'other', title: '其他会话', updatedAt: Date.now() - 1000 }
      ]
      unreadSessions = []
      const snapBefore = snapshotReads
      await act(async () => sse.onChunk('data: {"seq":4,"channel":"session-title","payload":{"sessionId":"s"}}\n\n'))
      await act(async () => clock.tick(300))
      ok(snapshotReads === snapBefore + 1 && document.body.textContent.includes('自动生成的新标题'), '脱敏 session-title 触发快照并更新标题')

      const otherMark = () => [...document.querySelectorAll('[data-testid="remote-home-row"]')]
        .find(el => el.textContent.includes('其他会话'))?.getAttribute('data-mark') ?? null
      await act(async () => sse.onChunk('data: {"seq":5,"channel":"agent-error","payload":{"sessionId":"other","message":"临时出错"}}\n\n'))
      ok(otherMark() !== 'unread', 'agent-error 不能直接标为未读', otherMark())

      await act(async () => sse.onChunk('data: {"seq":6,"channel":"turn-settled","payload":{"sessionId":"other","outcome":"completed"}}\n\n'))
      ok(otherMark() === 'unread', 'turn-settled(completed) 应标为未读', otherMark())

      await act(async () => sse.onChunk('data: {"seq":7,"channel":"turn-settled","payload":{"sessionId":"other","outcome":"stopped"}}\n\n'))
      ok(otherMark() !== 'unread', 'turn-settled(stopped) 应移除未读', otherMark())

      // 快照在途期间收到 session-seen，迟到快照里的旧 unreadSessions 不能让未读点复活
      pendingSnapshot = Promise.withResolvers()
      const delayed = pendingSnapshot
      await act(async () => sse.onChunk('data: {"seq":8,"channel":"sessions-changed","payload":{}}\n\n'))
      await act(async () => clock.tick(300))
      await act(async () => sse.onChunk('data: {"seq":9,"channel":"session-seen","payload":{"sessionId":"other"}}\n\n'))
      pendingSnapshot = null
      await act(async () => delayed.resolve({ sessions: sessionsList, questions, runners, unreadSessions: ['other'] }))
      ok(otherMark() !== 'unread', '快照在途期间的 session-seen 不被迟到快照覆盖', otherMark())

      // 第二轮第 1 条：历史在途期间 先 session-seen 后 turn-settled(failed)，旧历史返回后重放 session-seen 不能清掉新未读
      const currentMark = () => [...document.querySelectorAll('[data-testid="remote-home-row"]')]
        .find(el => el.textContent.includes('自动生成的新标题'))?.getAttribute('data-mark') ?? null
      lateHistory = Promise.withResolvers()
      const oldHistory = lateHistory
      await act(async () => sse.onChunk('data: {"seq":10,"channel":"turn-settled","payload":{"sessionId":"s","outcome":"completed"}}\n\n'))
      await act(async () => sse.onChunk('data: {"seq":11,"channel":"session-seen","payload":{"sessionId":"s"}}\n\n'))
      await act(async () => sse.onChunk('data: {"seq":12,"channel":"turn-settled","payload":{"sessionId":"s","outcome":"failed"}}\n\n'))
      ok(currentMark() === 'unread', '已读后新失败应标为未读', currentMark())
      lateHistory = null
      historyUnreadRuns = ['new-run']
      await act(async () => oldHistory.resolve({ messages, unreadRunIds: ['old-run'], hasMore: true, nextBefore: 'm' }))
      ok(currentMark() === 'unread', '旧历史返回重放 session-seen 不能清掉之后新到的未读', currentMark())
      historyUnreadRuns = undefined

      // 快照在途期间按原顺序重放 session-seen -> turn-settled(completed)，最终应保持未读
      await act(async () => sse.onChunk('data: {"seq":13,"channel":"session-seen","payload":{"sessionId":"other"}}\n\n'))
      pendingSnapshot = Promise.withResolvers()
      const snapOrder = pendingSnapshot
      await act(async () => sse.onChunk('data: {"seq":14,"channel":"sessions-changed","payload":{}}\n\n'))
      await act(async () => clock.tick(300))
      await act(async () => sse.onChunk('data: {"seq":15,"channel":"session-seen","payload":{"sessionId":"other"}}\n\n'))
      await act(async () => sse.onChunk('data: {"seq":16,"channel":"turn-settled","payload":{"sessionId":"other","outcome":"completed"}}\n\n'))
      pendingSnapshot = null
      await act(async () => snapOrder.resolve({ sessions: sessionsList, questions, runners, unreadSessions: [] }))
      ok(otherMark() === 'unread', '快照按原顺序重放 session-seen 与 turn-settled，后到的完成保留未读', otherMark())

      // 第二轮第 2 条 + 第三轮第 1 条：仅上一份里正在忙（运行/压缩/重试）或等待中的 runner 退出才标未读；未知/空闲退出不标，重复推送不重复标
      await act(async () => sse.onChunk('data: {"seq":17,"channel":"session-seen","payload":{"sessionId":"s"}}\n\n'))
      await act(async () => sse.onChunk('data: {"seq":18,"channel":"runners","payload":[]}\n\n'))
      await act(async () => sse.onChunk('data: {"seq":19,"channel":"state","payload":{"sessionId":"s","isStreaming":false,"isAgentRunning":false,"isCompacting":false}}\n\n'))
      ok(currentMark() === null, '初始无未读无运行', currentMark())
      await act(async () => sse.onChunk('data: {"seq":20,"channel":"runners","payload":[{"id":"r0","runId":"r0","sessionId":"s","running":false,"conn":"exited","failed":true}]}\n\n'))
      ok(currentMark() === null, '上一份 runners 里没有该实例时，直接出现退出不标未读', currentMark())
      await act(async () => sse.onChunk('data: {"seq":21,"channel":"runners","payload":[{"id":"r1","runId":"r1","sessionId":"s","running":false}]}\n\n'))
      await act(async () => sse.onChunk('data: {"seq":22,"channel":"runners","payload":[{"id":"r1","runId":"r1","sessionId":"s","running":false,"conn":"exited","failed":true}]}\n\n'))
      ok(currentMark() === null, '空闲 runner 退出时不标未读', currentMark())
      await act(async () => sse.onChunk('data: {"seq":23,"channel":"runners","payload":[{"id":"r1","runId":"r1","sessionId":"s","running":false,"retry":{"attempt":1,"maxAttempts":3}}]}\n\n'))
      await act(async () => sse.onChunk('data: {"seq":24,"channel":"agent-error","payload":{"sessionId":"s","message":"synthetic failure"}}\n\n'))
      await act(async () => sse.onChunk('data: {"seq":25,"channel":"runners","payload":[{"id":"r1","runId":"r1","sessionId":"s","running":false,"conn":"exited","failed":true,"retry":{"attempt":1,"maxAttempts":3}}]}\n\n'))
      ok(currentMark() === 'unread' && !document.querySelector('.t3-stop'), '重试忙态下无 turn-settled 的 pi 异常退出不算忙且标为未读、不显示停止按钮', currentMark())
      await act(async () => sse.onChunk('data: {"seq":26,"channel":"session-seen","payload":{"sessionId":"s"}}\n\n'))
      await act(async () => sse.onChunk('data: {"seq":27,"channel":"runners","payload":[{"id":"r1","runId":"r1","sessionId":"s","running":false,"conn":"exited","failed":true,"retry":{"attempt":1,"maxAttempts":3}}]}\n\n'))
      ok(currentMark() === null, '已读后同一退出 runner 再次出现在 runners 事件中不复活未读', currentMark())
      await act(async () => sse.onChunk('data: {"seq":28,"channel":"runners","payload":[{"id":"r2","runId":"r2","sessionId":"s","running":false,"waiting":true}]}\n\n'))
      await act(async () => sse.onChunk('data: {"seq":29,"channel":"runners","payload":[{"id":"r2","runId":"r2","sessionId":"s","running":false,"conn":"exited","failed":true}]}\n\n'))
      ok(currentMark() === 'unread', '等待用户中的 runner 异常退出也应标为未读', currentMark())

      unreadSessions = ['s']
      runners = [{ id: 'r1', runId: 'r1', sessionId: 's', running: false, conn: 'exited', failed: true, retry: { attempt: 1, maxAttempts: 3 } }]
      await reconnect()
      ok(currentMark() === 'unread' && !document.querySelector('.t3-stop'), '快照含 exited+retry runner 时不显示运行中也不显示停止按钮', currentMark())
      runners = []
      unreadSessions = []

      // 第二轮第 3 条：state 先到、runners 尚未更新为忙时不显示无反应的停止按钮；runners 到后显示并能发出 run.abort
      await reconnect()
      aborts = []
      await act(async () => sse.onChunk('data: {"seq":30,"channel":"runners","payload":[{"id":"r1","runId":"r1","sessionId":"s","running":false}]}\n\n'))
      await act(async () => sse.onChunk('data: {"seq":31,"channel":"state","payload":{"sessionId":"s","isStreaming":true,"isCompacting":true}}\n\n'))
      ok(!document.querySelector('.t3-stop'), 'state 先到但 runners 未到时不显示无效停止按钮')
      await act(async () => sse.onChunk('data: {"seq":32,"channel":"runners","payload":[{"id":"r1","runId":"r1","sessionId":"s","running":false,"compacting":true}]}\n\n'))
      const stopAfterRunners = document.querySelector('.t3-stop')
      ok(!!stopAfterRunners, 'runners 到达后显示停止按钮')
      await act(async () => stopAfterRunners.click())
      assert.deepEqual(aborts, [{ runId: 'r1' }], 'runners 到达后点击停止发出正确的 run.abort')


      const settled = frames => frames.filter(f => f.channel === 'turn-settled')
      assert.equal(settled(crash('idle').frames).length, 0, '空闲退出不结算')
      for (const mode of ['short', 'retry']) {
        const { frames, taskId, retry } = crash(mode)
        const last = frames.filter(f => f.channel === 'runners').at(-1)?.payload[0]
        assert.equal(retry, undefined, '退出清理重试状态')
        assert.equal(last?.conn, 'exited', '宿主推送最终退出状态')
        assert.equal(last.retry, undefined)
        assert.deepEqual(settled(frames).map(f => [f.payload.taskId, f.payload.outcome]), [[taskId, 'failed']], '按原任务仅结算一次')
        let seq = mode === 'short' ? 50 : 80
        runners = [{ ...last, conn: 'ready', ...(mode === 'retry' ? { retry: { attempt: 1, maxAttempts: 3 } } : {}) }]
        unreadSessions = []
        await act(async () => sse.onChunk('event: resync\ndata: ' + JSON.stringify({ reason: 'buffer_overflow', latestSeq: seq }) + '\n\n'))
        if (mode === 'retry') ok(currentMark() === 'running' && !!document.querySelector('.t3-stop'), '退出前重试等待仍可停止')
        else ok(currentMark() !== 'unread', '短任务没有先行忙态或未读')
        runners = [last]
        for (const frame of frames) {
          await act(async () => sse.onChunk('data: ' + JSON.stringify({ seq: ++seq, ...frame }) + '\n\n'))
        }
        await act(async () => clock.tick(2000))
        ok(currentMark() === 'unread' && !document.querySelector('.t3-stop'), mode + ' 异常退出后应已结算且不可停止', currentMark())
      }
    }
  } finally { await act(async () => root.unmount()); clock.reset(); RelayTunnel.closeAll() }
  {
    const sideRoot = createRoot(document.getElementById('root'))
    const sideConn = { ...connection, computerName: '测试电脑' }
    try {
      await act(async () => sideRoot.render(React.createElement(Sidebar, {
        open: true, width: 256, layout: 'flat', onToggleOpen: () => {}, onToggleLayout: () => {},
        connection: sideConn, connections: [sideConn], streamState: 'open', via: 'direct',
        sessions: [{ id: 'a', title: '压缩中', updatedAt: 1 }, { id: 'b', title: '重试中', updatedAt: 1 }],
        projects: [], questions: [], activeSessionId: null,
        runners: [
          { id: 'ra', runId: 'ra', sessionId: 'a', running: false, compacting: true },
          { id: 'rb', runId: 'rb', sessionId: 'b', running: false, retry: { attempt: 2, maxAttempts: 3 } }
        ],
        onSelectSession: () => {}, onNewSession: () => {}, onPinSession: () => {},
        onArchiveSession: () => {}, onDeleteSession: () => {}, onSessionMenu: () => {},
        onOpenSettings: () => {}, onOpenUsage: () => {}, onSwitchConnection: () => {}
      })))
      const chips = [...document.querySelectorAll('.t3-thread-row__status-chip')].map(el => el.textContent)
      assert.deepEqual(chips, ['运行中', '运行中'], '侧栏对独立压缩和自动重试会话均显示运行中')
      ok(true, '侧栏对独立压缩和自动重试会话均显示运行中')
    } finally { await act(async () => sideRoot.unmount()) }
  }
  const counts = [probes, snapshotReads]
  network.dispatchEvent(new window.Event('change'))
  window.dispatchEvent(new window.Event('online'))
  document.dispatchEvent(new window.Event('resume'))
  document.dispatchEvent(new window.Event('visibilitychange'))
  window.dispatchEvent(Object.assign(new window.Event('pageshow'), { persisted: true }))
  assert.deepEqual([probes, snapshotReads], counts, '卸载后无网络或恢复监听器')
})
