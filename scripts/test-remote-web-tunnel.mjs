import './lib/test-isolate.mjs'
import { createECDH, randomBytes } from 'node:crypto'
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
  const prevWs = globalThis.WebSocket
  globalThis.WebSocket = class {
    constructor(url) {
      this.url = url
      this.id = relay.next++
      if (!relay.host) { setTimeout(() => this.onclose?.({ code: 4004 }), 0); return }
      relay.clients.set(this.id, this)
      setTimeout(() => {
        relay.host.emit('message', { data: JSON.stringify({ t: 'open', c: this.id }) })
        this.onopen?.({})
      }, 0)
    }
    send(text) { relay.host.emit('message', { data: JSON.stringify({ t: 'msg', c: this.id, d: text }) }) }
    close() { if (relay.clients.delete(this.id)) relay.host.emit('message', { data: JSON.stringify({ t: 'close', c: this.id }) }) }
  }

  try {
    const W = await importTestBundle({
      stdin: {
        contents: `
          export * from './src/web-remote/src/api/tunnel'
          export { pairViaPayload, RemoteClient, RemoteEventStream } from './src/web-remote/src/api/client'
        `,
        resolveDir: process.cwd(),
        loader: 'ts'
      },
      alias: { '@shared': `${process.cwd()}/src/shared` }
    })

    await withTestDir('inkstone-web-tunnel-', async (dataDir) => {
      const devices = new D.RemoteDeviceStore(dataDir)
      const webPush = new D.RemoteWebPush(dataDir)
      const sentMessages = []
      const handlers = {
        async snapshot() { return { activeSessionId: 's1', sessions: [{ id: 's1', title: '测试会话', updatedAt: Date.now(), messageCount: 1 }] } },
        async history() { return { ok: true, data: { messages: [{ id: 'm1', role: 'assistant', text: '你好，砚' }] } } },
        async command(cmd) { sentMessages.push(cmd); return { ok: true, data: { accepted: true } } },
        async pushVapidKey() { return { ok: true, data: { publicKey: await webPush.vapidPublicKey() } } },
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
        const conn = await W.pairViaPayload(parsedRelay, 'iPhone Safari')
        ok(!!conn.token && !!conn.deviceId, 'Web/PWA 完成 E2EE 配对并获取设备令牌')

        const client = new W.RemoteClient(conn)
        const snap = await client.snapshot()
        ok(snap.sessions.length === 1 && snap.sessions[0].title === '测试会话', '经加密隧道拉取会话快照')

        await client.send('s1', '帮我跑单测')
        ok(sentMessages.some((m) => m.action === 'send' && m.text === '帮我跑单测'), '经加密隧道发送消息')

        const vapidKey = await client.pushVapidKey()
        ok(Buffer.from(vapidKey, 'base64url').length === 65, '经加密隧道获取本机 VAPID 公钥')

        const ecdh = createECDH('prime256v1')
        ecdh.generateKeys()
        await client.pushSubscribe({
          endpoint: 'https://web.push.apple.com/sub-abc',
          keys: { p256dh: ecdh.getPublicKey(null, 'uncompressed').toString('base64url'), auth: randomBytes(16).toString('base64url') }
        })
        ok(await webPush.subscriptionCount() === 1, '经加密隧道完成 Web Push 订阅')
        await client.pushUnsubscribe('https://web.push.apple.com/sub-abc')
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

        W.RelayTunnel.closeAll()
      } finally {
        bridge.stop()
        await server.stop()
      }
    })
  } finally {
    globalThis.WebSocket = prevWs
  }
})
