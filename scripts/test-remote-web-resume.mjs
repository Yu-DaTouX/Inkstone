import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { parseHTML } from 'linkedom'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, _, { compileInline }) => {
  const { App, RemoteClient, RemoteHttpError, RelayTunnel, saveConnections } = await compileInline(`
    export { App } from './src/web-remote/src/App'
    export { RemoteClient, RemoteHttpError } from './src/web-remote/src/api/client'
    export { RelayTunnel } from './src/web-remote/src/api/tunnel'
    export { saveConnections } from './src/web-remote/src/api/storage'
  `, { packages: 'external', jsx: 'automatic', alias: {
    '@icons': `${process.cwd()}/src/renderer/src/ui/icons.tsx`, '@coss': `${process.cwd()}/src/renderer/src/ui-coss`,
    '@shared': `${process.cwd()}/src/shared`, '@design': `${process.cwd()}/src/renderer/src/design`
  } })
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>')
  const storage = new Map()
  Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true, CSS: { escape: String },
    ResizeObserver: class { observe() {} disconnect() {} }, requestAnimationFrame: fn => setTimeout(fn, 16), cancelAnimationFrame: clearTimeout,
    localStorage: { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) }
  })
  Object.assign(window, { location: new URL('http://127.0.0.1/?session=s'), innerWidth: 390, innerHeight: 844,
    matchMedia: () => ({ matches: false }), history: { pushState() {}, replaceState() {} } })
  for (const fn of ['scrollTo', 'scrollIntoView', 'showModal', 'close']) window.HTMLElement.prototype[fn] = () => {}
  const network = new window.EventTarget()
  Object.defineProperty(navigator, 'connection', { value: network, configurable: true })
  const connection = { id: 'pc', deviceId: 'd', token: 't', relay: { hostKey: 'h', clientKey: 'c' } }
  saveConnections([connection])
  let probes = 0, outline, sse, snapshotReads = 0, writes = 0, pages = 0, questions = [], lateQuestions, receipt = 'accepted'
  let messages = [{ id: 'm', role: 'user', text: '初始消息' }]
  const tunnel = RelayTunnel.for(connection.relay)
  tunnel.checkNetwork = () => probes++
  tunnel.stream = (path, headers, h) => { sse = h; return () => h.onEnd() }
  RemoteClient.prototype.call = async (action, args) => {
    switch (action) {
      case 'status':
        snapshotReads++
        return { sessions: [{ id: 's', title: '测试会话', updatedAt: Date.now() }], questions }
      case 'questions': return lateQuestions?.promise ?? { questions }
      case 'session.history':
        if (args.before) {
          assert.equal(args.before, args.outlineOnly || outline ? 'm' : 'old')
          if (args.outlineOnly) return { messages: [{ id: 'old', role: 'user', text: '更早消息' }] }
          if (outline) return outline.promise
          if (++pages === 1) throw new RemoteHttpError(0, 'offline')
          return { messages: [{ id: 'first', role: 'user', text: '最初一条' }] }
        }
        return { messages, hasMore: true, nextBefore: 'm' }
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
    await act(async () => document.querySelector('[data-testid="remote-outline"]').click())
    await act(async () => document.querySelector('.rw-outline-text').click())
    await act(async () => sse.onChunk('data: {"seq":2,"channel":"msg-add","payload":{"id":"live","role":"user","text":"新到消息"}}\n\n'))
    await act(async () => outline.resolve({ messages: [{ id: 'old', role: 'user', text: '更早消息' }], hasMore: true, nextBefore: 'old' }))
    ok(document.body.textContent.includes('新到消息'), '大纲定位读旧页不覆盖实时尾部')
    outline = null
    await act(async () => document.querySelector('.rw-load-more').click())
    await act(async () => clock.tick(500))
    ok(pages === 2 && document.body.textContent.includes('最初一条'), '翻页断线按原游标补读一次')
  } finally { await act(async () => root.unmount()); clock.reset(); RelayTunnel.closeAll() }
  const counts = [probes, snapshotReads]
  network.dispatchEvent(new window.Event('change'))
  window.dispatchEvent(new window.Event('online'))
  document.dispatchEvent(new window.Event('resume'))
  document.dispatchEvent(new window.Event('visibilitychange'))
  window.dispatchEvent(Object.assign(new window.Event('pageshow'), { persisted: true }))
  assert.deepEqual([probes, snapshotReads], counts, '卸载后无网络或恢复监听器')
})
