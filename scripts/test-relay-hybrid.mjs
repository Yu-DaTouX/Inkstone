import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, _compile, { compileInline, tempDir }) => {
  const m = await compileInline(`
    export * from './src/main/relay-bridge/crypto'
    export { TunnelSession } from './src/main/relay-bridge/tunnel'
    export { hybridPins } from './src/main/relay-bridge/hybrid-pins'
    export { RelayTunnel } from './src/shared/remote-tunnel-client'
  `)
  const p = m.nodeRelayPrimitives
  const client = await m.generateKeyPair()
  const host = await m.generateKeyPair()
  const pins = m.hybridPins(await tempDir())
  const offers = new Set()
  let authorized = 0
  const oldServer = async (hi, key) => {
    const eph = await m.generateKeyPair()
    const channel = await m.serverSession({ serverStatic: key, serverEph: eph, clientStaticRaw: m.fromB64u(hi.c), clientEphRaw: m.fromB64u(hi.e) })
    return { channel, reply: { t: 'hi', e: m.toB64u(eph.raw) } }
  }
  for (const modern of [false, true]) {
    const eph = await m.generateKeyPair()
    const hi = { t: 'hi', v: 2, c: m.toB64u(client.raw), e: m.toB64u(eph.raw) }
    const send = async (reply, post) => {
      const channel = await m.clientSession({ clientStatic: client, clientEph: eph, serverStaticRaw: host.raw, serverEphRaw: m.fromB64u(reply.e) })
      const answer = await post(await channel.seal({ t: 'auth', name: 'legacy' }))
      assert.equal((await channel.open(answer)).t, 'welcome')
    }
    if (!modern) {
      const { channel, reply } = await oldServer(hi, host)
      await send(reply, async auth => { assert.equal((await channel.open(auth)).t, 'auth'); return channel.seal({ t: 'welcome' }) })
    } else {
      const frames = []
      const session = new m.TunnelSession({ send: t => frames.push(t), close() {} }, { hostKey: host, target: () => null, authenticate: async () => ({ ok: true, client: { kind: 'phone' } }) })
      await session.hello(JSON.stringify(hi))
      await send(JSON.parse(frames.shift()), async auth => { await session.auth(await session.channel.open(auth)); await new Promise(r => setImmediate(r)); return frames.shift() })
      session.close()
    }
    ok(true, `旧客户端 → ${modern ? '新' : '旧'}主机`)
  }
  async function attempt(mode, key = host) {
    const config = { join: 'wss://fixture.invalid', clientKey: m.toB64u(client.secret), hostKey: m.toB64u(key.raw) }
    const tunnel = new m.RelayTunnel(config, 'test', { primitives: p, randomBytes, secureOnly: () => false, hybridPins: pins,
      openSocket() {
        let old
        const deliver = data => queueMicrotask(() => ws.onmessage({ data }))
        const mutate = (msg, side) => {
          if (mode === side + '-strip') delete msg.pq
          if (mode === side + '-short') msg.pq = 'AA'
          if (mode === side + '-bad') msg.pq = msg.pq.slice(0, -1) + '='
          if (mode === side + '-flip') msg.pq = (msg.pq[0] === 'A' ? 'B' : 'A') + msg.pq.slice(1)
          return JSON.stringify(msg)
        }
        const pipe = {
          send: data => deliver(data.startsWith('{') ? mutate(JSON.parse(data), 'answer') : data),
          close: () => queueMicrotask(() => ws.onclose({ code: 1006 }))
        }
        if (!mode.startsWith('old')) new m.TunnelSession(pipe, { hostKey: key, target: () => null, authenticate: async () => {
          authorized++; return { ok: true, client: { kind: 'phone', name: 'test' } }
        } })
        const ws = { close: () => pipe.onclose?.(), async send(data) {
          if (data.startsWith('{')) {
            const hi = JSON.parse(data)
            assert.equal(hi.pq.length, 2091)
            assert.ok(data.length < 4096 && !offers.has(hi.pq))
            offers.add(hi.pq)
            if (mode.startsWith('old')) {
              old = await oldServer(hi, key)
              deliver(JSON.stringify(old.reply))
            } else pipe.onmessage(mutate(hi, 'offer'))
          } else if (old) {
            assert.equal((await old.channel.open(data)).pq, 1)
            deliver(await old.channel.seal({ t: 'welcome', ...(mode === 'old-lie' ? { pq: 1 } : {}) }))
          } else pipe.onmessage(data)
        } }
        queueMicrotask(() => ws.onopen())
        return ws
      }
    })
    try { await tunnel.connect() } finally { tunnel.close() }
  }
  await attempt('old')
  await assert.rejects(attempt('old-lie'))
  for (const side of ['offer', 'answer']) for (const mutation of ['strip', 'short', 'flip', 'bad']) {
    await assert.rejects(attempt(`${side}-${mutation}`))
    assert.equal(authorized, 0)
  }
  ok(!pins.has(m.toB64u(host.raw)), '旧端兼容；明文改删、长度和编码错误、加密声明冲突均拒绝，不消费配对码或污染能力记录')
  await attempt('new'); await attempt('new')
  assert.equal(authorized, 2)
  assert.ok(pins.has(m.toB64u(host.raw)))
  await assert.rejects(attempt('old'), /降级|Downgrade/)
  ok(true, '新端每次生成独立封装密钥，已认证主机拒绝降级')
})
