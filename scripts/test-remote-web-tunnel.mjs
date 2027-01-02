import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { createECDH, createHash, randomBytes } from 'node:crypto'
import { importTestBundle } from './lib/test-bundle.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const D = await importTestBundle({
    stdin: {
      contents: `
        export * from './src/main/relay-bridge/index'
        export { RemoteServer } from './src/main/remote-server'
        export { RemoteDeviceStore } from './src/main/remote-devices'
        export { RemoteWebPush } from './src/main/remote-web-push'
      `,
      resolveDir: process.cwd(),
      loader: 'ts'
    }
  })

  // Mock in-memory relay broker so no network is required
  const relay = { host: null, clients: new Map(), next: 1 }
  class HostSocket {
    readyState = 0
    listeners = {}
    constructor(url) {
      if (url.includes('/v1/join/')) return new globalThis.WebSocket(url)
      this.url = url
      relay.host = this
      setTimeout(() => { this.readyState = 1; this.emit('open', {}) }, 0)
    }
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn) }
    emit(type, ev) { for (const fn of this.listeners[type] ?? []) fn(ev) }
    send(text) {
      if (text === 'ping') return this.emit('message', { data: 'pong' })
      const msg = JSON.parse(text)
      const c = relay.clients.get(msg.c)
      if (!c) return
      if (msg.t === 'msg') setTimeout(() => c.onmessage?.({ data: msg.d }), 0)
      if (msg.t === 'kick') { relay.clients.delete(msg.c); setTimeout(() => c.onclose?.({ code: 1000 }), 0) }
    }
    close() { this.readyState = 3 }
  }
  const delayed = 'ws://100.64.0.9:37892/remote/v1/tunnel'
  const attempts = []
  const authSends = []
  const fullRoom = 'wss://full.test/v1/join/a'
  const offline = 'wss://offline.test/v1/join/a'
  const broken = 'wss://broken.test/v1/join/a'
  let lostSocket
  const prevWs = globalThis.WebSocket
  globalThis.WebSocket = class {
    constructor(url) {
      this.url = url
      attempts.push(url)
      if (url === broken) throw new Error('socket failed')
      if (url === offline || url === fullRoom) { queueMicrotask(() => this.onclose?.({ code: url === fullRoom ? 4029 : 4004 })); return }
      if (url === delayed) {
        lostSocket = this
        this.send = () => {}
        this.close = () => { this.closed = true }
        setTimeout(() => this.onopen?.({}), 0)
        return
      }
      this.id = relay.next++
      if (!relay.host) { setTimeout(() => this.onclose?.({ code: 4004 }), 0); return }
      relay.clients.set(this.id, this)
      setTimeout(() => {
        relay.host.emit('message', { data: JSON.stringify({ t: 'open', c: this.id }) })
        this.onopen?.({})
      }, 0)
    }
    addEventListener(type, fn) { this['on' + type] = fn }
    send(text) {
      this.sent = (this.sent ?? 0) + 1
      if (this.sent === 2) authSends.push(this.url)
      relay.host.emit('message', { data: JSON.stringify({ t: 'msg', c: this.id, d: text }) })
    }
    close() { if (relay.clients.delete(this.id)) relay.host.emit('message', { data: JSON.stringify({ t: 'close', c: this.id }) }) }
  }

  try {
    const W = await importTestBundle({
      stdin: {
        contents: `
          export * from './src/web-remote/src/api/tunnel'
          export { mergeHistoryTail, readForSync, RemoteRefresh, settleQuestion } from './src/web-remote/src/api/refresh'
          export { pairViaPayload, RemoteClient, RemoteHttpError, RemoteEventStream } from './src/web-remote/src/api/client'
        `,
        resolveDir: process.cwd(),
        loader: 'ts'
      },
      alias: { '@shared': `${process.cwd()}/src/shared` }
    })

    let reads = 0
    const recovered = await W.readForSync(async () => {
      if (!reads++) throw new W.RemoteHttpError(0, 'disconnected')
      return 'snapshot'
    }, () => true)
    ok(recovered === 'snapshot' && reads === 2, '重同步仅在传输失败时补读一次')
    const sync = new W.RemoteRefresh()
    const signal = { channel: 'todos', runtime: { sessionId: 'background' }, payload: {} }
    const readsFor = []
    assert.equal(sync.accept(signal, 'background', scope => readsFor.push(scope)), false)
    assert.deepEqual(readsFor, ['history'], '查看电脑后台会话时，脱敏计划通知触发按会话补读')
    const finishPlan = sync.beginHistory('background')
    const full = { ...signal, payload: [{ text: '后台计划' }] }
    sync.accept(full, 'background')
    sync.accept({ ...full, runtime: { sessionId: 'other' } }, 'other')
    assert.deepEqual(finishPlan(), [full], '历史迟到时只重放同会话计划')
    assert.equal(sync.accept({ ...full, runtime: undefined }, null), false, '无归属的计划数组不能套用到当前会话')
    const prior = { messages: [{ id: 'old' }, { id: 'm' }], hasMore: true, nextBefore: 'old' }
    const fresh = { messages: [{ id: 'm', text: 'new' }], hasMore: true, nextBefore: 'm' }
    const merged = W.mergeHistoryTail(prior, fresh)
    ok(merged.messages.length === 2 && merged.messages[1].text === 'new' && merged.nextBefore === 'old', '尾页刷新保留已加载的前页和对应游标')
    const changed = W.mergeHistoryTail({ messages: [{ id: 'else' }] }, fresh)
    ok(changed.messages.length === 1 && changed.nextBefore === 'm', '历史不连续时消息和游标一起更新')
    const pendingQueue = sync.beginHistory('s1')
    let invalidations = 0
    for (const channel of ['queue', 'msg-add', 'msg-update', 'tool']) {
      assert.equal(sync.accept({ channel, payload: { sessionId: 's1' } }, 's1', () => invalidations++), false)
    }
    ok(invalidations === 4 && pendingQueue(0).length === 0, '脱敏事件只通知补读，不重放空队列或空消息')
    let questions = ['A']
    let version = 0
    const refresh = async response => {
      const mine = ++version
      const result = await response
      if (mine === version) questions = result
    }
    let release
    const inFlight = refresh(new Promise(done => { release = done }))
    await W.settleQuestion(Promise.resolve(), () => true, () => { questions = [] }, () => refresh(['B']))
    release(['A', 'B'])
    await inFlight
    ok(questions.join() === 'B', '审批完成后补读下一条问题，迟到列表不能恢复旧问题')
    const delta = seq => ({ channel: 'msg-update', seq, payload: { id: 'm', patch: { textDelta: 'a' } } })
    const stale = sync.beginHistory('s1')
    const snapshot = sync.beginSnapshot()
    const finish = sync.beginHistory('s1')
    sync.accept(delta(1), 's1')
    sync.accept({ channel: 'session-title', seq: 2, payload: { sessionId: 's1', title: '新标题' } }, 's1')
    sync.accept(delta(3), 's2')
    sync.accept(delta(4), 's1')
    ok(stale() === null && snapshot().map(e => e.seq).join() === '2', '丢弃过期响应，快照只重放列表事件')
    ok(finish(1).map(e => e.seq).join() === '4', '历史只重放游标后的本会话增量')
    ok(!sync.accept(delta(1), 's1'), '迟到的已包含增量不重复追加')
    const old = sync.beginSnapshot()
    sync.reset()
    ok(old() === null && sync.accept(delta(1), 's1'), '重连后作废旧快照并清空游标')

    await withTestDir('inkstone-web-tunnel-', async (dataDir) => {
      const devices = new D.RemoteDeviceStore(dataDir)
      const webPush = new D.RemoteWebPush(dataDir)
      const sentMessages = []
      let unreadSessions = ['s1']
      const plan = { todos: [{ text: '写测试', done: false, status: 'running' }], stale: true }
      const diff = { branch: 'main', added: 1, removed: 0, total: 2, truncated: false, files: [{ path: 'a.ts', status: 'M', added: 1, removed: 0, patch: '@@ -1 +1 @@\n+甲\n' }, { path: 'b.png', status: 'A', omitted: 'binary' }] }
      const diffAsked = []
      const handlers = {
        async snapshot() { return { agent: { activeSessionId: 's1', runners: [{ runId: 'run1' }] }, sessions: [{ id: 's1', title: '测试会话', updatedAt: Date.now(), messageCount: 1 }], ...(unreadSessions ? { unreadSessions } : {}) } },
        async history() { return { ok: true, data: { messages: [{ id: 'm1', role: 'assistant', text: '你好，砚' }], plan } } },
        async diff(...args) { diffAsked.push(args); return { ok: true, data: diff } },
        async command(cmd) { sentMessages.push(cmd); return { ok: true, data: { accepted: true } } },
        async pushVapidKey(deviceId) { return { ok: true, data: { publicKey: await webPush.vapidPublicKey(), endpointHash: await webPush.endpointHash(deviceId) } } },
        async pushSubscribe(deviceId, sub) { return { ok: true, data: { subscribed: await webPush.subscribe(deviceId, sub) } } },
        async pushUnsubscribe(deviceId, ep) { return { ok: true, data: { removed: await webPush.unsubscribe(deviceId, ep) } } }
      }
      const relayToken = 'web-tunnel-test-token-0123456789'
      const server = new D.RemoteServer({ host: '127.0.0.1', port: 0, devices, handlers, relayToken })
      await server.start()
      const bridge = new D.RelayBridge(dataDir, {
        target: () => ({ host: '127.0.0.1', port: server.info.port, relayToken }),
        startYanPairing: () => devices.startPairing(),
        WebSocket: HostSocket
      })

      try {
        await bridge.apply({ enabled: true, url: 'https://140-238-198-229.sslip.io' })
        await new Promise((r) => setTimeout(r, 20))

        // 1. Direct Tailscale link parsing + HTTPS Relay web pairing link (generate relay last so its pairing code is active)
        const { link: directWebLink } = await bridge.pairLink('phone', ['ws://100.64.0.9:37892/remote/v1/tunnel'], 'http://100.64.0.9:37892/')
        ok(directWebLink.startsWith('http://100.64.0.9:37892/#p='), 'Tailscale/Radmin 直连生成同源 HTTP Web 链接')
        const parsedDirect = W.parsePairingPayload(directWebLink)
        ok(!!parsedDirect && parsedDirect.direct?.[0] === 'ws://100.64.0.9:37892/remote/v1/tunnel', 'Web 端正确解析直连配对链接')

        const { link: relayWebLink } = await bridge.pairLink('phone', [], 'https://140-238-198-229.sslip.io/r/')
        ok(relayWebLink.startsWith('https://140-238-198-229.sslip.io/r/#p='), '中继配对生成 HTTPS Web 链接且载荷在 fragment 中')
        const parsedRelay = W.parsePairingPayload(relayWebLink)
        ok(!!parsedRelay && parsedRelay.join?.startsWith('wss://140-238-198-229.sslip.io/v1/join/'), 'Web 端正确解析中继配对链接')

        // 2. Full E2EE pairing + API calls + Web Push subscription over tunnel
        assert.equal(parsedRelay.backups, undefined)
        const raw = JSON.parse(Buffer.from(relayWebLink.split('#p=')[1], 'base64url'))
        const payload = { ...raw, b: [raw.r, 'file:///x', offline, offline, broken, delayed, 'wss://extra.test'] }
        const multi = W.parsePairingPayload('#p=' + Buffer.from(JSON.stringify(payload)).toString('base64url'))
        assert.deepEqual(multi.backups, [offline, broken, delayed])
        authSends.length = 0
        const conn = await W.pairViaPayload({ ...multi, direct: [raw.r, 'wss://other.test'] }, 'iPhone Safari')
        assert.deepEqual(conn.relay.backups, multi.backups)
        ok(authSends.length === 1, '两条候选都回应时只发送一次带配对码的认证')
        ok(!!conn.token && !!conn.deviceId, 'Web/PWA 完成 E2EE 配对并获取设备令牌')

        const legacy = { join: raw.r, hostKey: conn.relay.hostKey, clientKey: conn.relay.clientKey }
        const oldTunnel = W.RelayTunnel.for(legacy)
        await oldTunnel.connect()
        oldTunnel.close()
        const failover = W.RelayTunnel.for({ ...legacy, join: broken, backups: [offline, fullRoom, raw.r] })
        const allFail = W.RelayTunnel.for({ ...legacy, join: broken, backups: [offline] })
        assert.notEqual(failover, allFail)
        try {
          attempts.length = 0
          const start = Date.now()
          await failover.connect()
          assert.deepEqual(attempts, [broken, offline, fullRoom, raw.r])
          ok(Date.now() - start < 2000, '打开失败、4004 和 4029 都立即切换下一条')
          failover.reset()
          attempts.length = 0
          await failover.connect()
          assert.deepEqual(attempts, [raw.r])
          await assert.rejects(allFail.connect())
          assert.equal(allFail.lastFailure, 'offline')
        } finally { failover.close(); allFail.close() }
        const silent = W.RelayTunnel.for({ ...legacy, join: delayed, backups: [raw.r] })
        try {
          const start = Date.now()
          await silent.connect()
          ok(Date.now() - start >= 2900 && Date.now() - start < 6000 && lostSocket.closed, '主中继无回音约三秒启动备用，胜出后关掉主连接')
        } finally { silent.close() }
        const refused = W.RelayTunnel.for({ ...legacy, clientKey: W.newClientKey(), backups: [offline] })
        try {
          attempts.length = 0
          await assert.rejects(refused.connect(), { denied: true })
          assert.deepEqual(attempts, [raw.r])
        } finally { refused.close() }
        const race = W.RelayTunnel.for({ ...legacy, direct: [delayed] })
        try {
          const connecting = race.connect()
          await assert.rejects(race.request('POST', '/remote/v1/call/session.send', {
            timeoutMs: 20, headers: { authorization: 'Bearer ' + conn.token },
            body: JSON.stringify({ sessionId: 's1', text: '已在握手中超时' })
          }), { timedOut: true })
          await connecting
          ok(lostSocket.closed && race.via === 'relay' && !race.directUrl, '直连已打开但握手悬挂，中继认证后胜出并关闭落选连接')
          lostSocket.onclose?.({ code: 1006 })
          race.checkNetwork()
          await race.request('GET', '/remote/v1/health')
          ok(race.via === 'relay' && !race.probeTimer && !sentMessages.some(m => m.text === '已在握手中超时'), '迟到关闭不影响胜出连接，换网探活不重发已超时的写请求')
        } finally { race.close() }
        const client = new W.RemoteClient(conn)
        const snap = await client.snapshot()
        ok(snap.sessions.length === 1 && snap.sessions[0].title === '测试会话', '经加密隧道拉取会话快照')

        ok(snap.activeSessionId === 's1' && snap.runners[0].runId === 'run1', '从桌面 agent 快照读取活动会话和实例')
        assert.deepEqual(snap.unreadSessions, ['s1'])
        unreadSessions = undefined
        ok((await client.snapshot()).unreadSessions === undefined, '未读会话随快照到达；旧电脑端不带时不冒充空名单')
        assert.deepEqual((await client.history('s1')).plan, plan)
        ok(true, '历史带回待办清单和过期标记')
        assert.deepEqual(await client.diff('s1'), diff)
        ok(diffAsked.length === 1 && diffAsked[0][0] === 's1', '会话改动走 session.diff，只按传入的会话读取')
        const tunnel = W.RelayTunnel.for(conn.relay)
        const healthy = tunnel.ws
        const wake = new W.RemoteEventStream(conn, {})
        let resets = 0
        wake.reconnectNow = () => resets++
        wake.lastActivity = Date.now() - 23_000
        wake.wake()
        const probe = tunnel.probeTimer
        wake.wake()
        wake.networkChanged()
        ok(probe && tunnel.probeTimer === probe && resets === 0, '短时唤醒立即探活，重复唤醒和换网共用一次探测')
        await client.snapshot()
        ok(!tunnel.probeTimer && tunnel.ws === healthy, '收到加密回包后撤销超时，健康连接和请求不受影响')
        wake.lastActivity = Date.now() - 90_000
        wake.wake()
        ok(resets === 1, '持续静默后仍会尝试重连')
        await client.send('s1', '帮我跑单测')
        ok(sentMessages.some((m) => m.action === 'send' && m.text === '帮我跑单测'), '经加密隧道发送消息')

        wake.stop()
        wake.wake()
        ok(resets === 1 && !tunnel.probeTimer, '停止订阅后唤醒不能重连或发起探测')
        const request = tunnel.request.bind(tunnel)
        const loseReceipt = () => {
          tunnel.request = async (...args) => {
            await request(...args)
            tunnel.request = request
            throw new Error('lost response')
          }
        }
        const before = sentMessages.length
        const unavailable = { name: 'RemoteHttpError', status: 0 }
        loseReceipt()
        await assert.rejects(client.send('s1', '重试同一条'), unavailable)
        await client.send('s1', '重试同一条')
        ok(sentMessages.length === before + 1, '已执行但回执丢失时，重试不重复发送')
        await client.send('s1', '重试同一条')
        ok(sentMessages.length === before + 2, '收到成功回执后再次发送相同内容属于新请求')
        loseReceipt()
        await assert.rejects(client.newSession(), unavailable)
        await client.newSession()
        ok(sentMessages.length === before + 3, '创建会话丢失回执后重试不重复创建')

        loseReceipt()
        await assert.rejects(client.send('s1', '第一稿'), unavailable)
        await client.send('s1', '第二稿')
        ok(sentMessages.length === before + 5 && sentMessages.at(-1).text === '第二稿', '丢失回执后更改草稿必须换键')
        const vapidKey = await client.pushVapidKey()
        ok(Buffer.from(vapidKey, 'base64url').length === 65, '经加密隧道获取本机 VAPID 公钥')

        const ecdh = createECDH('prime256v1')
        ecdh.generateKeys()
        await client.pushSubscribe({
          endpoint: 'https://web.push.apple.com/sub-abc',
          keys: { p256dh: ecdh.getPublicKey(null, 'uncompressed').toString('base64url'), auth: randomBytes(16).toString('base64url') }
        })
        ok(await webPush.subscriptionCount() === 1, '经加密隧道完成 Web Push 订阅')
        const expectedHash = createHash('sha256').update('https://web.push.apple.com/sub-abc').digest('hex')
        ok((await client.pushRegistration()).endpointHash === expectedHash && !await webPush.endpointHash('unpaired'), '端点摘要只对应本设备')
        await client.pushUnsubscribe('https://web.push.apple.com/sub-abc')
        ok(!(await client.pushRegistration()).endpointHash, '服务端删除订阅后不再报告端点摘要')
        ok(await webPush.subscriptionCount() === 0, '经加密隧道退订 Web Push')

        // 3. SSE event stream over E2EE tunnel
        const events = []
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('SSE timeout')), 5000)
          const stream = new W.RemoteEventStream(conn, {
            onEvent: (ev) => {
              events.push(ev)
              if (ev.channel === 'session-title') {
                clearTimeout(timer)
                stream.stop()
                resolve()
              }
            },
            onResync: () => {},
            onState: (s) => {
              if (s === 'open') server.publish({ ch: 'session-title', payload: { sessionId: 's1', title: '新标题' } })
            },
            onUnauthorized: () => reject(new Error('unexpected unauthorized'))
          })
          stream.start()
        })
        ok(events.some((e) => e.channel === 'session-title' && e.payload.title === '新标题'), '经加密隧道实时接收 SSE 事件流')

        // 保留 WebSocket 的打开状态，只丢弃旧连接的下行帧，模拟短时锁屏后半开连接。
        let opens = 0
        const titles = [], refreshes = []
        const resumed = Promise.withResolvers()
        const directory = Promise.withResolvers()
        const resumeStream = new W.RemoteEventStream(conn, {
          onEvent: event => {
            if (event.channel === 'sessions-changed') {
              sync.accept(event, null, scope => { refreshes.push(scope); directory.resolve() })
            }
            if (event.channel !== 'session-title') return
            titles.push(event.payload.title)
            if (titles.length === 1) {
              tunnel.ws.onmessage = () => {}
              server.publish({ ch: 'sessions-changed', payload: null })
              server.publish({ ch: 'session-title', payload: { sessionId: 's1', title: '锁屏期间' } })
              resumeStream.wake()
            } else resumed.resolve()
          },
          onState: state => { if (state === 'open') opens++ },
          onResync: () => resumed.reject(new Error('unexpected resync')),
          onUnauthorized: () => resumed.reject(new Error('unexpected unauthorized'))
        })
        const deadline = setTimeout(() => {
          const error = new Error('短时假死未及时恢复或漏掉目录变更')
          resumed.reject(error)
          directory.reject(error)
        }, 7000)
        try {
          resumeStream.start()
          await Promise.all([resumed.promise, directory.promise])
          assert.deepEqual(titles, ['新标题', '锁屏期间'])
          assert.deepEqual(refreshes, ['sessions'], '重连后补收断线期间的目录变更，即使当前未打开会话')
          ok(opens === 2 && tunnel.ws !== healthy && !tunnel.probeTimer, '假死探活超时后只重连一次，从旧游标补齐事件')
        } finally {
          clearTimeout(deadline)
          resumeStream.stop()
          W.RelayTunnel.closeAll()
        }
      } finally {
        bridge.stop()
        await server.stop()
      }
    })
  } finally {
    globalThis.WebSocket = prevWs
  }
})
