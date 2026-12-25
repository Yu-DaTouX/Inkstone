import './lib/test-isolate.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

// 安卓原生版用 Kotlin 重写了一遍隧道加密。这里用电脑端的实现按固定密钥算出一组结果，
// android/app/src/test 的 CoreTest 拿同一份文件核对；协议改了而安卓没跟上，两边总有一边会失败。
// 有意改协议时：node scripts/test-android-relay-vector.mjs --update 重新生成，再改 Kotlin
const file = 'android/app/src/test/resources/relay-vector.json'

await runSuite(import.meta.url, async (ok) => {
  const m = await importTestBundle({
    stdin: {
      contents: `
        export * from './src/shared/relay-crypto'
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
  const client = new m.RelayChannel(m.relayClientKeys(p, { clientSecret, ephSecret, hostRaw: host, hostEphRaw: hostEph }), m.relayFrameCodec(p))
  const server = new m.RelayChannel(m.relayServerKeys(p, {
    hostSecret, ephSecret: hostEphSecret, clientRaw: p.publicKey(clientSecret), clientEphRaw: p.publicKey(ephSecret)
  }), m.relayFrameCodec(p))
  const vector = {
    clientSecret: m.toB64u(clientSecret), ephSecret: m.toB64u(ephSecret), host: m.toB64u(host), hostEph: m.toB64u(hostEph),
    fingerprint: m.hostFingerprintWith(p, m.toB64u(host)),
    clientFrames: [client.seal({ t: 'auth', name: '手机' }), client.seal({ t: 'abort', id: 'w1' })],
    serverFrames: [server.seal({ t: 'welcome' }), server.seal({ t: 'chunk', text: '你好' })]
  }
  const text = JSON.stringify(vector, null, 2) + '\n'
  if (process.argv.includes('--update')) writeFileSync(file, text)
  ok(readFileSync(file, 'utf8').replaceAll('\r\n', '\n') === text, '安卓端的加密测试向量和电脑端当前实现一致')
})
