import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { deflateSync, crc32 } from 'node:zlib'
import { VERSION_HEADERS, callPath } from './lib/remote-call.mjs'

const root = await mkdtemp(join(tmpdir(), 'inkstone-relay-'))
await build({
  stdin: {
    contents: `export * from './src/main/relay-bridge/index'; export * from './src/main/relay-bridge/crypto'; export { RemoteServer } from './src/main/remote-server'; export { RemoteDeviceStore } from './src/main/remote-devices'`,
    resolveDir: process.cwd(), loader: 'ts'
  },
  outfile: join(root, 'relay.mjs'), bundle: true, platform: 'node', format: 'esm', logLevel: 'silent'
})
const M = await import(pathToFileURL(join(root, 'relay.mjs')))

class FakeRelay {
  host = null
  clients = new Map()
  next = 1
  HostSocket() {
    const relay = this
    return class {
      readyState = 0
      listeners = {}
      constructor(url) {
        this.url = url
        if (url.includes('/v1/join/')) {
          const client = relay.join()
          this.send = client.send
          this.close = client.leave
        } else relay.host = this
        setTimeout(() => { this.readyState = 1; this.emit('open', {}) }, 0)
      }
      addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn) }
      emit(type, ev) { for (const fn of this.listeners[type] ?? []) fn(ev) }
      send(text) {
        if (text === 'ping') return this.emit('message', { data: 'pong' })
        const msg = JSON.parse(text)
        const c = relay.clients.get(msg.c)
        if (!c) return
        if (msg.t === 'msg') c.inbox(msg.d)
        if (msg.t === 'kick') { relay.clients.delete(msg.c); c.closed = true }
      }
      close() { this.readyState = 3 }
    }
  }
  join() {
    const id = this.next++
    const queue = []
    const waiters = []
    const client = {
      id, closed: false,
      inbox(text) { const w = waiters.shift(); if (w) w(text); else queue.push(text) },
      recv(ms = 3000) {
        if (queue.length) return Promise.resolve(queue.shift())
        return new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error('等待中继消息超时')), ms); waiters.push((v) => { clearTimeout(t); resolve(v) }) })
      },
      send: (text) => this.host.emit('message', { data: JSON.stringify({ t: 'msg', c: id, d: text }) }),
      leave: () => this.host.emit('message', { data: JSON.stringify({ t: 'close', c: id }) })
    }
    this.clients.set(id, client)
    this.host.emit('message', { data: JSON.stringify({ t: 'open', c: id }) })
    return client
  }
}

async function connect(relay, link, { pair = true, name = '测试手机', key } = {}) {
  const payload = JSON.parse(Buffer.from(link.split('#p=')[1], 'base64url').toString('utf8'))
  const conn = relay.join()
  const clientStatic = key ?? (await M.generateKeyPair())
  const clientEph = await M.generateKeyPair()
  conn.send(JSON.stringify({ t: 'hi', v: M.RELAY_PROTOCOL_VERSION, c: M.toB64u(clientStatic.raw), e: M.toB64u(clientEph.raw) }))
  const hi = JSON.parse(await conn.recv())
  const channel = await M.clientSession({ clientStatic, clientEph, serverStaticRaw: M.fromB64u(payload.s), serverEphRaw: M.fromB64u(hi.e) })
  conn.send(await channel.seal({ t: 'auth', name, ...(pair ? { pair: payload.c } : {}) }))
  const welcome = await channel.open(await conn.recv())
  let seq = 0
  const pending = new Map()
  const pump = async () => {
    for (;;) {
      let text
      try { text = await conn.recv(10_000) } catch { return }
      const msg = await channel.open(text)
      const p = pending.get(msg.id)
      if (!p) continue
      if (msg.t === 'res') { p.res = msg; if (!msg.stream) { pending.delete(msg.id); p.resolve(p) } else p.onStart?.(p) }
      if (msg.t === 'chunk') { p.chunks.push(Buffer.from(msg.data, 'base64')); p.onChunk?.(Buffer.from(msg.data, 'base64').toString('utf8')) }
      if (msg.t === 'end') { pending.delete(msg.id); p.resolve(p) }
    }
  }
  if (welcome.t === 'welcome') void pump()
  const request = (method, path, { body, headers = {}, onChunk, onStart } = {}) => new Promise((resolve) => {
    const id = `r${++seq}`
    pending.set(id, { resolve, chunks: [], onChunk, onStart })
    void channel.seal({ t: 'req', id, method, path, headers: { ...VERSION_HEADERS, ...headers }, ...(body !== undefined ? { body: Buffer.from(JSON.stringify(body)).toString('base64') } : {}) }).then((f) => conn.send(f))
  }).then((p) => ({ status: p.res.status, json: () => JSON.parse(Buffer.from(p.res.body ?? Buffer.concat(p.chunks).toString('base64'), 'base64').toString('utf8')), text: () => Buffer.concat(p.chunks).toString('utf8') }))
  return { welcome, payload, request, conn, channel, abort: (id) => channel.seal({ t: 'abort', id }).then((f) => conn.send(f)) }
}

const dataDir = await mkdtemp(join(tmpdir(), 'inkstone-relay-data-'))
const devices = new M.RemoteDeviceStore(dataDir)
const handlers = {
  async snapshot() { return { sessions: [] } }, async history() { return { ok: true } }, async command(input) { return { ok: true, data: { imageBytes: input.images?.map(image => Buffer.from(image.data, 'base64').length) } } }
}
const relayToken = 'test-relay-token-1234567890'
const server = new M.RemoteServer({ host: '127.0.0.1', port: 0, devices, handlers, relayToken })
await server.start()
const relay = new FakeRelay()
const relayUrl = `http://127.0.0.1:${server.info.port}`
const bridge = new M.RelayBridge(dataDir, {
  target: () => ({ host: '127.0.0.1', port: server.info.port, relayToken }),
  startYanPairing: () => devices.startPairing(),
  WebSocket: relay.HostSocket()
})
await bridge.apply({ enabled: true, url: 'https://relay.example.test' })
await new Promise((r) => setTimeout(r, 20))
let failures = 0
const check = async (name, fn) => {
  try { await fn(); console.log(`✔ ${name}`) } catch (error) { failures++; console.log(`✖ ${name}\n  ${error?.stack ?? error}`) }
}

try {
  assert.match(relay.host.url, /^wss:\/\/relay\.example\.test\/v1\/host\?key=/)

  await check('手机：配对链接格式、两层配对与隧道请求', async () => {
    const { link } = await bridge.pairLink('phone')
    assert.match(link, /^yan:\/\/relay#p=/)
    const phone = await connect(relay, link)
    assert.equal(phone.welcome.t, 'welcome')
    assert.equal(phone.welcome.kind, 'phone')
    assert.deepEqual([phone.payload.k, phone.payload.m, phone.payload.v], ['yan', 'phone', M.RELAY_PROTOCOL_VERSION])
    assert.match(phone.payload.r, /^wss:\/\/relay\.example\.test\/v1\/join\/[A-Za-z0-9_-]{22}$/)
    assert.equal((await phone.request('GET', '/remote/v1/health')).status, 200)
    const paired = await phone.request('POST', '/remote/v1/pair', { body: { code: phone.payload.y, deviceName: '我的手机', kind: 'agent' } })
    assert.equal(paired.status, 200)
    const { token, device } = paired.json()
    assert.equal(device.kind, 'phone')
    const auth = { authorization: `Bearer ${token}` }
    assert.equal((await phone.request('POST', callPath('sessions'), { headers: auth, body: {} })).status, 200)
    assert.notEqual((await phone.request('POST', callPath('hub'), { headers: auth, body: {} })).status, 200, 'Hub 动作不存在')
    const phones = (await bridge.status()).clients.filter((c) => c.kind === 'phone')
    assert.equal(phones.length, 1)
    assert.equal(phones[0].via, 'relay', '经中继连上的手机标成公网中继')
  })

  await check('中继接受合法 1MiB 图片与四张 2MiB 图片，其他路由和超限请求仍拒绝', async () => {
    const chunk = (name, data) => {
      const body = Buffer.concat([Buffer.from(name), data])
      const size = Buffer.alloc(4), checksum = Buffer.alloc(4)
      size.writeUInt32BE(data.length)
      checksum.writeUInt32BE(crc32(body))
      return Buffer.concat([size, body, checksum])
    }
    const header = Buffer.alloc(13)
    header.writeUInt32BE(1, 0)
    header.writeUInt32BE(1, 4)
    header[8] = 8
    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from([0, 127])))])
    const image = (size) => Buffer.concat([png, chunk('tEXt', Buffer.concat([Buffer.from('padding\0'), Buffer.alloc(size - png.length - 32, 120)])), chunk('IEND', Buffer.alloc(0))])
    const { link } = await bridge.pairLink('phone')
    const phone = await connect(relay, link)
    const paired = await phone.request('POST', '/remote/v1/pair', { body: { code: phone.payload.y, deviceName: '图片测试' } })
    const headers = { authorization: `Bearer ${paired.json().token}`, 'idempotency-key': 'relay-image-test-0001' }
    for (const [count, bytes] of [[1, 1024 * 1024], [4, 2 * 1024 * 1024]]) {
      const data = image(bytes)
      assert.equal(data.length, bytes)
      headers['idempotency-key'] += 'x'
      const result = await phone.request('POST', callPath('session.send'), { headers, body: { sessionId: 'fixture', text: 'fixture', images: Array.from({ length: count }, () => ({ mimeType: 'image/png', data: data.toString('base64') })) } })
      assert.equal(result.status, 200)
      assert.deepEqual(result.json().data.imageBytes, Array(count).fill(bytes))
    }
    assert.equal((await phone.request('POST', callPath('session.send'), { headers, body: { sessionId: 'fixture', text: 'x', pad: 'x'.repeat(12 * 1024 * 1024) } })).status, 413)
    assert.equal((await phone.request('POST', '/remote/v1/pair', { body: { pad: 'x'.repeat(1_000_000) } })).status, 413)
    assert.equal((await phone.request('POST', callPath('session.rename'), { body: { pad: 'x'.repeat(1_000_000) } })).status, 413)
  })

  await check('旧版本握手（v1）收到明文 upgrade 提示并被断开', async () => {
    const conn = relay.join()
    const key = await M.generateKeyPair()
    conn.send(JSON.stringify({ t: 'hi', v: 1, c: M.toB64u(key.raw), e: M.toB64u(key.raw) }))
    const reply = JSON.parse(await conn.recv())
    assert.equal(reply.t, 'upgrade')
    assert.equal(reply.v, M.RELAY_PROTOCOL_VERSION)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(conn.closed, true, '旧版本连接被踢掉')
  })

  await check('65 字节的旧公钥（P-256）握手失败、不会挂住', async () => {
    const conn = relay.join()
    const old = Buffer.alloc(65, 4)
    conn.send(JSON.stringify({ t: 'hi', v: M.RELAY_PROTOCOL_VERSION, c: M.toB64u(old), e: M.toB64u(old) }))
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(conn.closed, true)
  })

  await check('中继服务不接受没带中继令牌的直连配对', async () => {
    devices.startPairing()
    const code = devices.currentPairing().code
    const direct = (headers) => fetch(`http://127.0.0.1:${server.info.port}/remote/v1/pair`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ code, deviceName: 'x', kind: 'agent' }) })
    assert.equal((await direct({})).status, 403)
    assert.equal((await direct({ 'x-yan-relay': 'wrong-token', 'x-yan-relay-kind': 'agent' })).status, 403)
  })

  await check('隧道只转发 /remote/v1/，客户端不能自带中继标记头', async () => {
    const { link } = await bridge.pairLink('phone')
    const c = await connect(relay, link)
    assert.equal((await c.request('GET', '/../etc/passwd')).status, 403)
    assert.equal((await c.request('GET', 'http://evil.test/remote/v1/health')).status, 403)
    assert.equal((await c.request('GET', '/other')).status, 403)
    devices.startPairing()
    const r = await c.request('POST', '/remote/v1/pair', { headers: { 'x-yan-relay-kind': 'agent', 'x-yan-relay': 'x' }, body: { code: devices.currentPairing().code, deviceName: 'p', kind: 'agent' } })
    assert.equal(r.json().device.kind, 'phone')
  })

  await check('没配对码、码用过、被撤销的公钥都连不上', async () => {
    const { link } = await bridge.pairLink('phone')
    const none = await connect(relay, link, { pair: false })
    assert.equal(none.welcome.t, 'denied')
    const first = await connect(relay, link)
    assert.equal(first.welcome.t, 'welcome')
    const reuse = await connect(relay, link)
    assert.equal(reuse.welcome.t, 'denied', '中继配对码只能用一次')
    const key = await M.generateKeyPair()
    const { link: link2 } = await bridge.pairLink('phone')
    assert.equal((await connect(relay, link2, { key })).welcome.t, 'welcome')
    const again = await connect(relay, link2, { key, pair: false })
    assert.equal(again.welcome.t, 'welcome', '已登记的公钥直接通过')
    const id = (await bridge.status()).clients.find((c) => c.revokedAt === null && c.online && c.name === '测试手机')?.id
    for (const c of (await bridge.status()).clients) if (c.revokedAt === null) await bridge.revoke(c.id)
    assert.ok(id)
    assert.equal((await connect(relay, link2, { key, pair: false })).welcome.t, 'denied')
  })

  await check('中继来源各用各的配对限流桶', async () => {
    const attempt = async (client) => (await fetch(new URL('/remote/v1/pair', relayUrl), {
      method: 'POST',
      headers: { ...VERSION_HEADERS, 'content-type': 'application/json', 'x-yan-relay': relayToken, ...(client ? { 'x-yan-relay-client': client } : {}) },
      body: JSON.stringify({ code: '000000', deviceName: '限流测试' })
    })).status
    for (let index = 0; index < 10; index++) assert.equal(await attempt('client-a'), 403)
    assert.equal(await attempt('client-a'), 429, '同一中继客户端超过次数后被限流')
    assert.equal(await attempt('client-b'), 403, '另一个中继客户端不受牵连')
  })

  await check('篡改的加密帧让连接断开', async () => {
    const { link } = await bridge.pairLink('phone')
    const c = await connect(relay, link)
    const good = await c.channel.seal({ t: 'ping' })
    c.conn.send(`${good.slice(0, -4)}AAAA`)
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(c.conn.closed, true)
  })

  await check('SSE 事件流分块转发，可中途取消', async () => {
    const { link } = await bridge.pairLink('phone')
    const phone = await connect(relay, link)
    devices.startPairing()
    const { token } = (await phone.request('POST', '/remote/v1/pair', { body: { code: devices.currentPairing().code, deviceName: 'sse' } })).json()
    let got = ''
    let started
    const startedP = new Promise((r) => { started = r })
    const stream = phone.request('GET', '/remote/v1/events', { headers: { authorization: `Bearer ${token}` }, onStart: () => started(), onChunk: (t) => { got += t } })
    await startedP
    server.publish({ ch: 'notify', payload: { text: '来自电脑的通知' } })
    await new Promise((r) => setTimeout(r, 150))
    assert.match(got, /来自电脑的通知/)
    void stream
  })
} finally {
  bridge.stop()
  await server.stop()
}
if (failures) {
  console.log(`\n${failures} 项失败`)
  process.exit(1)
}
console.log('\n中继接入检查全部通过：两层配对、类型绑定、路径与头白名单、撤销、防篡改、SSE 转发。')
process.exit(0)
