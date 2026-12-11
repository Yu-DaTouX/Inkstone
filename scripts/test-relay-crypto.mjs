import './lib/test-isolate.mjs'
import { webcrypto } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

const load = async (contents, resolveDir) => {
  return importTestBundle({ stdin: { contents, resolveDir, loader: 'ts' } })
}

// RFC 7748 §6.1：Alice / Bob 的私钥、公钥和共享密钥
const RFC = {
  alice: '77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a',
  alicePub: '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a',
  bob: '5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb',
  bobPub: 'de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f',
  shared: '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742'
}

const VECTOR = {
  hostRaw: '7f701b57745fa4fc912df7d7919dbaa2cef82f22f438aaba68180a3dab0a8168',
  send: '3543e2fa6e133dd36295605047bc54555f1a4894b6a8e558933d981b9eddc426',
  recv: '6c85c4ac695634e168cad4964165c1773914001026365f7e1ed0039abbf6cc7a',
  text: JSON.stringify({ t: 'auth', name: '手机 😀' }),
  frame: 'x.AAAAAAAAAABoh92gdVhyDPboX0YC0TWt5Iyatm2lLgRdDeRE4Byoo8k0gQwR7Aaf-dQwLedez9nj'
}

await runSuite(import.meta.url, async (ok) => {
  const D = await load(`export * from './src/main/relay-bridge/crypto'; export * from './src/shared/relay-crypto'`, process.cwd())
  const sides = [['电脑', D.nodeRelayPrimitives]]
  if (existsSync(join('mobile', 'node_modules', '@noble', 'curves'))) {
    const M = await load(`export { mobileRelayPrimitives } from './src/api/relay'`, join(process.cwd(), 'mobile'))
    sides.push(['手机', M.mobileRelayPrimitives])
  } else {
    console.log('- 手机端原语跳过：未安装 mobile 依赖')
  }

  const hex = (bytes) => Buffer.from(bytes).toString('hex')
  const secret = (n) => new Uint8Array(32).map((_, i) => (i * 13 + n) & 255 || 1)
  const s = { client: secret(1), clientEph: secret(2), host: secret(3), hostEph: secret(4) }

  for (const [name, P] of sides) {
    const fromHex = (h) => new Uint8Array(Buffer.from(h, 'hex'))
    ok(hex(P.publicKey(fromHex(RFC.alice))) === RFC.alicePub && hex(P.publicKey(fromHex(RFC.bob))) === RFC.bobPub, `${name}：RFC 7748 公钥向量一致`)
    ok(hex(P.ecdh(fromHex(RFC.alice), fromHex(RFC.bobPub))) === RFC.shared && hex(P.ecdh(fromHex(RFC.bob), fromHex(RFC.alicePub))) === RFC.shared, `${name}：RFC 7748 共享密钥一致`)
    ok(hex(P.publicKey(s.host)) === VECTOR.hostRaw, `${name}：公钥向量一致`)
    const client = D.relayClientKeys(P, { clientSecret: s.client, ephSecret: s.clientEph, hostRaw: P.publicKey(s.host), hostEphRaw: P.publicKey(s.hostEph) })
    const server = D.relayServerKeys(P, { hostSecret: s.host, ephSecret: s.hostEph, clientRaw: P.publicKey(s.client), clientEphRaw: P.publicKey(s.clientEph) })
    ok(hex(client.send) === VECTOR.send && hex(client.recv) === VECTOR.recv, `${name}：客户端密钥向量一致`)
    ok(hex(server.send) === VECTOR.recv && hex(server.recv) === VECTOR.send, `${name}：电脑端密钥与客户端互为收发`)
    const codec = D.relayFrameCodec(P)
    ok(codec.seal(client.send, 0, VECTOR.text) === VECTOR.frame, `${name}：加密帧向量一致`)
    ok(codec.open(server.recv, VECTOR.frame, 0) === VECTOR.text, `${name}：能解开向量帧`)
    const rejects = (fn) => { try { fn(); return false } catch { return true } }
    ok(rejects(() => codec.open(server.recv, VECTOR.frame, 1)), `${name}：计数不对（重放）拒绝`)
    const bytes = P.fromB64u(VECTOR.frame.slice(2))
    bytes[bytes.length - 1] ^= 1
    ok(rejects(() => codec.open(server.recv, `x.${P.toB64u(bytes)}`, 0)), `${name}：篡改帧拒绝`)
    ok(rejects(() => D.relayClientKeys(P, { clientSecret: s.client, ephSecret: s.clientEph, hostRaw: new Uint8Array(33), hostEphRaw: P.publicKey(s.hostEph) })), `${name}：非 32 字节公钥拒绝`)
    ok(rejects(() => D.relayClientKeys(P, { clientSecret: s.client, ephSecret: s.clientEph, hostRaw: new Uint8Array(65).fill(4), hostEphRaw: P.publicKey(s.hostEph) })), `${name}：旧版 65 字节 P-256 公钥拒绝`)
    ok(rejects(() => D.relayClientKeys(P, { clientSecret: s.client, ephSecret: s.clientEph, hostRaw: new Uint8Array(32), hostEphRaw: P.publicKey(s.hostEph) })), `${name}：低阶点（共享密钥全零）拒绝`)
  }

  const pair = await webcrypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const oldJwk = await webcrypto.subtle.exportKey('jwk', pair.privateKey)
  ok(!D.isCurrentKeyPair(oldJwk), '旧版 P-256 电脑密钥被认出是旧格式')
  let oldRejected = false
  await D.importKeyPair(oldJwk).catch(() => { oldRejected = true })
  ok(oldRejected, '旧版 P-256 电脑密钥不再被当成 X25519 读入')
  const fresh = await D.generateKeyPair()
  const jwk = await D.exportKeyPair(fresh)
  ok(jwk.crv === 'X25519' && D.isCurrentKeyPair(jwk) && fresh.raw.length === 32, '新密钥是 32 字节 X25519')
  const again = await D.importKeyPair(jwk)
  ok(hex(again.raw) === hex(fresh.raw), '导出再导入不变')

  const host = await D.generateKeyPair()
  const hostEph = await D.generateKeyPair()
  const phone = await D.generateKeyPair()
  const phoneEph = await D.generateKeyPair()
  const a = await D.clientSession({ clientStatic: phone, clientEph: phoneEph, serverStaticRaw: host.raw, serverEphRaw: hostEph.raw })
  const b = await D.serverSession({ serverStatic: host, serverEph: hostEph, clientStaticRaw: phone.raw, clientEphRaw: phoneEph.raw })
  const big = 'x'.repeat(2 * 1024 * 1024)
  ok((await b.open(await a.seal({ big }))).big === big, '随机密钥握手后 2 MiB 帧往返')
  let rejected = false
  await b.open('x.AAAA').catch(() => { rejected = true })
  ok(rejected, '坏帧以 Promise 拒绝而不是同步抛出')
})
