import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

// 加密隧道里的 SSH 字节流：被控端只连本机 sshd 的端口，只对开了 SSH 的设备放行，关开关时断开

const root = await mkdtemp(join(tmpdir(), 'inkstone-relay-ssh-'))
await build({
  stdin: {
    contents: `export { TunnelSession } from './src/main/relay-bridge/tunnel'; export * from './src/main/relay-bridge/crypto'; export * from './src/shared/relay-stream'`,
    resolveDir: process.cwd(), loader: 'ts'
  },
  outfile: join(root, 'm.mjs'), bundle: true, platform: 'node', format: 'esm', logLevel: 'silent'
})
const M = await import(pathToFileURL(join(root, 'm.mjs')).href)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (fn, ms = 5000, label = 'condition') => {
  const start = Date.now()
  while (!fn()) {
    if (Date.now() - start > ms) throw new Error(`等待超时：${label}`)
    await sleep(5)
  }
}
let failures = 0
const check = async (name, fn) => {
  try { await fn(); console.log(`✔ ${name}`) } catch (error) { failures++; console.log(`✖ ${name}\n  ${error?.stack ?? error}`) }
}

// 假的 sshd：把收到的字节原样回送，记下连进来的来源地址
const sshd = { connections: 0, remotes: [] }
const echo = createServer((socket) => {
  sshd.connections++
  sshd.remotes.push(socket.remoteAddress)
  socket.on('data', (chunk) => socket.write(chunk))
  socket.on('error', () => undefined)
})
await new Promise((resolve) => echo.listen(0, '127.0.0.1', resolve))
const sshdPort = echo.address().port

async function openSession({ kind = 'phone', sshPort = async () => sshdPort } = {}) {
  const hostKey = await M.generateKeyPair()
  const pipe = {
    frames: [], closed: null,
    send(frame) { this.frames.push(frame) },
    close(code) { this.closed = code },
    buffered() { return 0 },
    pause() {},
    resume() {}
  }
  const asked = []
  const session = new M.TunnelSession(pipe, {
    hostKey,
    authenticate: async (clientKey, name) => ({ ok: true, client: { id: 'c1', key: clientKey, name, kind, addedAt: 1, lastSeenAt: 1, revokedAt: null, pairedAt: 1, pendingUntil: null, online: true } }),
    target: () => null,
    sshPort: async (client) => { asked.push(client.id); return sshPort(client) }
  })
  const clientStatic = await M.generateKeyPair()
  const clientEph = await M.generateKeyPair()
  pipe.onmessage(JSON.stringify({ t: 'hi', v: M.RELAY_PROTOCOL_VERSION, x: 2, c: M.toB64u(clientStatic.raw), e: M.toB64u(clientEph.raw) }))
  await until(() => pipe.frames.length > 0, 5000, 'hi')
  const hi = JSON.parse(pipe.frames.shift())
  const channel = await M.clientSession({ clientStatic, clientEph, serverStaticRaw: hostKey.raw, serverEphRaw: M.fromB64u(hi.e) })
  pipe.onmessage(await channel.seal({ t: 'auth', name: 'test' }))
  await until(() => pipe.frames.length > 0, 5000, 'welcome')
  assert.equal((await channel.open(pipe.frames.shift())).t, 'welcome')
  const inbox = []
  const client = {
    pipe, session, asked, inbox,
    async send(msg) { pipe.onmessage(await channel.seal(msg)) },
    async next(pred = () => true, label = 'frame') {
      await until(() => {
        return pipe.frames.length > 0 || inbox.some(pred)
      }, 5000, label)
      while (pipe.frames.length) inbox.push(await channel.open(pipe.frames.shift()))
      const at = inbox.findIndex(pred)
      if (at < 0) return client.next(pred, label)
      return inbox.splice(at, 1)[0]
    }
  }
  return client
}

await check('开了 SSH 的设备：经隧道连本机 sshd，字节双向原样往返', async () => {
  const c = await openSession()
  await c.send({ t: 'tcp', id: 's1', op: 'open' })
  const ok = await c.next((m) => m.t === 'tcp' && m.id === 's1', 'ok')
  assert.equal(ok.op, 'ok')
  assert.deepEqual(c.asked, ['c1'])
  const payload = Buffer.from('SSH-2.0-test\r\n' + 'x'.repeat(100_000))
  await c.send({ t: 'tcp', id: 's1', op: 'data', d: payload.toString('base64') })
  let got = Buffer.alloc(0)
  while (got.length < payload.length) {
    const frame = await c.next((m) => m.t === 'tcp' && m.id === 's1' && m.op === 'data', 'echo')
    got = Buffer.concat([got, Buffer.from(frame.d, 'base64')])
  }
  assert.ok(got.equals(payload), '回送的字节一致')
  assert.equal(sshd.remotes.at(-1).replace(/^::ffff:/, ''), '127.0.0.1', 'sshd 看到的来源是本机')
  await c.send({ t: 'tcp', id: 's1', op: 'end' })
  c.session.close()
})

await check('没开 SSH 的设备、旁观者被拒，不连 sshd', async () => {
  const before = sshd.connections
  const off = await openSession({ sshPort: async () => null })
  await off.send({ t: 'tcp', id: 'a', op: 'open' })
  const denied = await off.next((m) => m.t === 'tcp' && m.id === 'a', 'denied')
  assert.equal(denied.op, 'end')
  assert.ok(denied.error)
  off.session.close()
  const viewer = await openSession({ kind: 'viewer' })
  await viewer.send({ t: 'tcp', id: 'b', op: 'open' })
  assert.equal((await viewer.next((m) => m.t === 'tcp' && m.id === 'b', 'viewer')).op, 'end')
  assert.deepEqual(viewer.asked, [], '旁观者连问都不问')
  viewer.session.close()
  await sleep(50)
  assert.equal(sshd.connections, before)
})

await check('同时打开的流有上限，id 重复和坏帧拒绝', async () => {
  const c = await openSession()
  for (let i = 0; i < M.RELAY_TCP_MAX_STREAMS; i++) await c.send({ t: 'tcp', id: `m${i}`, op: 'open' })
  for (let i = 0; i < M.RELAY_TCP_MAX_STREAMS; i++) assert.equal((await c.next((m) => m.t === 'tcp' && m.id === `m${i}`, `m${i}`)).op, 'ok')
  await c.send({ t: 'tcp', id: 'extra', op: 'open' })
  assert.equal((await c.next((m) => m.t === 'tcp' && m.id === 'extra', 'extra')).op, 'end')
  await c.send({ t: 'tcp', id: 'm0', op: 'open' })
  assert.equal((await c.next((m) => m.t === 'tcp' && m.id === 'm0', 'dup')).op, 'end')
  assert.equal(M.relayTcpFrame({ t: 'tcp', id: '../x', op: 'open' }), null)
  assert.equal(M.relayTcpFrame({ t: 'tcp', id: 'a', op: 'listen' }), null)
  assert.equal(M.relayTcpFrame({ t: 'tcp', id: 'a', op: 'data' }), null)
  c.session.close()
})

await check('被控端关掉 SSH：开着的连接立刻断开', async () => {
  const c = await openSession()
  await c.send({ t: 'tcp', id: 'k', op: 'open' })
  assert.equal((await c.next((m) => m.t === 'tcp' && m.id === 'k', 'ok')).op, 'ok')
  c.session.closeStreams()
  const end = await c.next((m) => m.t === 'tcp' && m.id === 'k', 'closed')
  assert.equal(end.op, 'end')
  assert.ok(end.error)
  c.session.close()
})

await check('sshd 没在跑：报错结束', async () => {
  const dead = createServer()
  await new Promise((resolve) => dead.listen(0, '127.0.0.1', resolve))
  const port = dead.address().port
  await new Promise((resolve) => dead.close(resolve))
  const c = await openSession({ sshPort: async () => port })
  await c.send({ t: 'tcp', id: 'z', op: 'open' })
  const end = await c.next((m) => m.t === 'tcp' && m.id === 'z', 'refused')
  assert.equal(end.op, 'end')
  assert.ok(end.error)
  c.session.close()
})

echo.close()
await rm(root, { recursive: true, force: true })
if (failures) {
  console.log(`${failures} 项失败`)
  process.exit(1)
}
