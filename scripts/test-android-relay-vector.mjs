import './lib/test-isolate.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

// 安卓原生版用 Kotlin 重写了一遍隧道加密、二进制内层帧与配对替换证明。这里用电脑端的实现按固定密钥算出一组结果，
// android/app/src/test 的 CoreTest 拿同一份文件核对；协议改了而安卓没跟上，两边总有一边会失败。
// 有意改协议时：node scripts/test-android-relay-vector.mjs --update 重新生成，再改 Kotlin
const file = 'android/app/src/test/resources/relay-vector.json'

await runSuite(import.meta.url, async (ok) => {
  const m = await importTestBundle({
    stdin: {
      contents: `
        export * from './src/shared/relay-crypto'
        export { ml_kem1024 } from '@noble/post-quantum/ml-kem.js'
        export { webRelayPrimitives } from './src/web-remote/src/api/tunnel'
        export * from './src/shared/relay-frames'
        export { nodeRelayPrimitives } from './src/main/relay-bridge/crypto'
        export { toB64u, hostFingerprintWith } from './src/shared/remote-tunnel-client'
      `,
      resolveDir: process.cwd(), loader: 'ts'
    },
    alias: { '@shared': `${process.cwd()}/src/shared` }
  })
  const p = m.nodeRelayPrimitives
  const key = (n) => Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + n) & 255)
  const [clientSecret, ephSecret, hostSecret, hostEphSecret] = [key(1), key(50), key(99), key(150)]
  const host = p.publicKey(hostSecret)
  const hostEph = p.publicKey(hostEphSecret)
  const clientPub = p.publicKey(clientSecret)
  const client = new m.RelayChannel(m.relayClientKeys(p, { clientSecret, ephSecret, hostRaw: host, hostEphRaw: hostEph }), m.relayFrameCodec(p))
  const server = new m.RelayChannel(m.relayServerKeys(p, {
    hostSecret, ephSecret: hostEphSecret, clientRaw: clientPub, clientEphRaw: p.publicKey(ephSecret)
  }), m.relayFrameCodec(p))
  const hooks = {
    ...m.defaultInnerHooks,
    deflateRaw: (bytes) => new Uint8Array(deflateRawSync(bytes)),
    inflateRaw: (bytes) => new Uint8Array(inflateRawSync(bytes))
  }
  const binaryPayload = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xde, 0xad, 0xbe, 0xef])
  const binaryInner = m.encodeInnerFrame({ t: 'res', id: 'r9', status: 200, b: binaryPayload }, { binary: true, hooks })
  const bigRepeatable = new Uint8Array(1024).fill(0x41)
  const compressedInner = m.encodeInnerFrame({ t: 'res', id: 'r10', status: 200, b: bigRepeatable }, { binary: true, compress: true, hooks })
  ok(compressedInner[0] === m.INNER_FRAME_DEFLATE && compressedInner.length < 100, '可压缩二进制帧自动启用 0x01 deflate 压缩')

  const proof = m.pairingReplacedProof(p, {
    staticSecret: hostSecret,
    peerPublicRaw: clientPub,
    hostPublicRaw: host,
    clientPublicRaw: clientPub
  })
  ok(m.verifyPairingReplacedProof(p, proof, { clientSecret, hostPublicRaw: host }), '客户端可用配对公钥验真配对替换证明')
  ok(!m.verifyPairingReplacedProof(p, 'forged-proof', { clientSecret, hostPublicRaw: host }), '伪造的配对替换证明被拒绝')

  const seed = m.concatRelayBytes(key(16), key(17))
  const kp = m.ml_kem1024.keygen(seed)
  const kem = { publicKey: kp.publicKey, ...m.ml_kem1024.encapsulate(kp.publicKey, key(18)) }
  const hybrid = m.relayServerKeys(p, { hostSecret, ephSecret: hostEphSecret, clientRaw: clientPub, clientEphRaw: p.publicKey(ephSecret), kem })
  for (const impl of [p, m.webRelayPrimitives]) {
    const keys = m.relayClientKeys(impl, { clientSecret, ephSecret, hostRaw: host, hostEphRaw: hostEph,
      kem: { ...kem, sharedSecret: m.ml_kem1024.decapsulate(kem.cipherText, kp.secretKey) } })
    ok(m.toB64u(keys.send) === m.toB64u(hybrid.recv) && m.toB64u(keys.recv) === m.toB64u(hybrid.send), (impl === p ? 'Node' : 'Web') + ' ML-KEM-1024 混合密钥双向一致')
  }
  const vector = {
    kemSeed: m.toB64u(seed), kemPublic: m.toB64u(kem.publicKey), kemCipher: m.toB64u(kem.cipherText),
    hybridSend: m.toB64u(hybrid.recv), hybridRecv: m.toB64u(hybrid.send),
    clientSecret: m.toB64u(clientSecret), ephSecret: m.toB64u(ephSecret), host: m.toB64u(host), hostEph: m.toB64u(hostEph),
    fingerprint: m.hostFingerprintWith(p, m.toB64u(host)),
    replacedProof: proof,
    binaryPayloadB64u: m.toB64u(binaryPayload),
    binaryInnerB64u: m.toB64u(binaryInner),
    compressedInnerB64u: m.toB64u(compressedInner),
    clientFrames: [client.seal({ t: 'auth', name: '手机' }), client.seal({ t: 'abort', id: 'w1' })],
    serverFrames: [server.seal({ t: 'welcome' }), server.seal({ t: 'chunk', text: '你好' })]
  }
  const text = JSON.stringify(vector, null, 2) + '\n'
  if (process.argv.includes('--update')) writeFileSync(file, text)
  ok(readFileSync(file, 'utf8').replaceAll('\r\n', '\n') === text, '安卓端的加密测试向量和电脑端当前实现一致')
})
