import './lib/test-isolate.mjs'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { createDecipheriv, createECDH, createPublicKey, createVerify, hkdfSync, randomBytes } from 'node:crypto'
import { importTestBundle } from './lib/test-bundle.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const mod = await importTestBundle({
    stdin: { contents: `export * from './src/main/remote-web-push'`, resolveDir: process.cwd(), loader: 'ts' }
  })

  const events = {}
  const shown = []
  let clients = []
  let target
  const worker = {
    addEventListener(kind, handler) { events[kind] = handler },
    registration: { scope: 'https://example.org/r/', showNotification: (_, opts) => shown.push(opts) },
    clients: { matchAll: async () => clients, openWindow(url) { target = url } }
  }
  runInNewContext(await readFile('src/web-remote/public/sw.js', 'utf8'), { self: worker, URL, setTimeout, clearTimeout })
  const invoke = (kind, payload) => {
    let done
    events[kind]({ ...payload, waitUntil(p) { done = p } })
    return done
  }
  const send = deviceId => invoke('push', { data: { json: () => ({ tag: 'done:s', deviceId, sessionId: 's #1' }) } })
  await send('phone-a')
  await send('phone-b')
  ok(shown.length === 2 && shown[0].tag !== shown[1].tag, '不同电脑的同名会话不会互相覆盖通知')
  const notification = { ...shown[1], close() {} }
  await invoke('notificationclick', { notification })
  const params = new URL(target).searchParams
  ok(params.get('device') === 'phone-b' && params.get('session') === 's #1', '冷启动通知保存配对身份和会话')
  clients = [{ id: 'tab', visibilityState: 'visible', url: worker.registration.scope, postMessage(message) { target = message }, focus() {} }]
  await invoke('message', { source: clients[0], data: { type: 'inkstone:active-device', deviceId: 'phone-a' } })
  await send('phone-a')
  await send('phone-b')
  await invoke('notificationclick', { notification })
  ok(shown.length === 3 && shown[2].data.deviceId === 'phone-b' && target.deviceId === 'phone-b' && target.sessionId === 's #1', '可见页面只静默当前电脑的通知，热启动仍定位到另一台设备')
  const tab = { ...clients[0], id: 'tab-after-restart', postMessage: () => invoke('message', { source: tab, data: { type: 'inkstone:active-device', deviceId: 'phone-a' } }) }
  clients = [tab]
  await send('phone-a')
  ok(shown.length === 3, 'worker 被回收后没有记录，先问可见页面，不重复弹通知')
  clients = [{ ...tab, id: 'silent', postMessage() {} }]
  await send('phone-a')
  ok(shown.length === 4, '页面不回应时照常通知')

  // 1. Endpoint SSRF validation
  ok(mod.validatePushEndpoint('https://web.push.apple.com/Q12345') !== null, '放行 Apple Web Push 公网 HTTPS 端点')
  ok(mod.validatePushEndpoint('https://fcm.googleapis.com/fcm/send/abc') !== null, '放行 FCM 公网 HTTPS 端点')
  ok(mod.validatePushEndpoint('http://web.push.apple.com/Q12345') === null, '拒绝明文 HTTP 推送端点')
  ok(mod.validatePushEndpoint('https://127.0.0.1/push') === null, '拒绝环回地址防 SSRF')
  ok(mod.validatePushEndpoint('https://localhost/push') === null, '拒绝 localhost 防 SSRF')
  ok(mod.validatePushEndpoint('https://192.168.1.10/push') === null, '拒绝私网 IP 防 SSRF')
  ok(mod.validatePushEndpoint('https://169.254.169.254/latest') === null, '拒绝云元数据地址防 SSRF')

  // 2. VAPID keygen + JWT ES256 verification
  const vapid = mod.generateVapidKeys()
  const rawPub = Buffer.from(vapid.publicKey, 'base64url')
  ok(rawPub.length === 65 && rawPub[0] === 0x04, 'VAPID 公钥是 65 字节未压缩 P-256 点')
  const authHeader = mod.createVapidAuthorization('https://web.push.apple.com/abc', vapid)
  const match = /^vapid t=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+), k=([A-Za-z0-9_-]+)$/.exec(authHeader)
  ok(!!match && match[3] === vapid.publicKey, 'VAPID Authorization 头格式符合 RFC 8292')
  const spkiPrefix = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex')
  const pubKeyObj = createPublicKey({ key: Buffer.concat([spkiPrefix, rawPub]), format: 'der', type: 'spki' })
  const verifier = createVerify('sha256')
  verifier.update(match[1])
  verifier.end()
  ok(verifier.verify({ key: pubKeyObj, dsaEncoding: 'ieee-p1363' }, Buffer.from(match[2], 'base64url')), 'VAPID ES256 JWT 验签通过')

  // 3. RFC 8291 aes128gcm round-trip decrypt
  const uaEcdh = createECDH('prime256v1')
  uaEcdh.generateKeys()
  const uaPublic = uaEcdh.getPublicKey(null, 'uncompressed')
  const authSecret = randomBytes(16)
  const sub = {
    endpoint: 'https://web.push.apple.com/test-sub-1',
    keys: { p256dh: uaPublic.toString('base64url'), auth: authSecret.toString('base64url') }
  }
  const plainObj = { kind: 'approval', sessionId: 's-42', title: '砚 · 等待确认', body: '有一个敏感操作需要确认', tag: 'approval:1', at: 123 }
  const encrypted = mod.encryptWebPushPayload(sub, Buffer.from(JSON.stringify(plainObj), 'utf8'))
  const salt = encrypted.subarray(0, 16)
  const rs = encrypted.readUInt32BE(16)
  const idlen = encrypted.readUInt8(20)
  const asPublic = encrypted.subarray(21, 21 + idlen)
  const body = encrypted.subarray(21 + idlen)
  ok(rs === 4096 && idlen === 65 && asPublic[0] === 0x04, 'RFC 8188 加密头格式正确')
  const shared = uaEcdh.computeSecret(asPublic)
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'ascii'), uaPublic, asPublic])
  const ikm = Buffer.from(hkdfSync('sha256', shared, authSecret, keyInfo, 32))
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'ascii'), 16))
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'ascii'), 12))
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce)
  decipher.setAuthTag(body.subarray(body.length - 16))
  const decrypted = Buffer.concat([decipher.update(body.subarray(0, body.length - 16)), decipher.final()])
  ok(decrypted[decrypted.length - 1] === 0x02, '解密末尾包含 0x02 终止分隔符')
  const decoded = JSON.parse(decrypted.subarray(0, decrypted.length - 1).toString('utf8'))
  ok(decoded.sessionId === 's-42' && decoded.kind === 'approval', 'RFC 8291 明文无损还原')

  // 4. Zero-plaintext event projection
  const approvalNotice = mod.buildPushNoticeFromEvent('approval', { id: 'a1', sessionId: 's1', detail: 'rm -rf /secret-token-123' })
  ok(approvalNotice && !JSON.stringify(approvalNotice).includes('secret-token-123'), '推送载荷不泄露命令或敏感明文')

  for (const channel of ['approval', 'ui-request', 'turn-settled', 'agent-error']) {
    ok(mod.buildPushNoticeFromEvent(channel, { silent: true, outcome: 'completed' }) === null, '电脑操作时不重复推送 ' + channel)
  }

  // 5. Persistence, deduplication, and 410 auto-cleanup
  await withTestDir('inkstone-web-push-', async (dir) => {
    const sent = []
    let nextStatus = 201
    const push = new mod.RemoteWebPush(dir, {
      fetchImpl: async (url, init) => {
        sent.push({ url, headers: init.headers })
        return { ok: nextStatus >= 200 && nextStatus < 300, status: nextStatus }
      }
    })
    const key1 = await push.vapidPublicKey()
    ok(await push.subscribe('dev-1', sub), '保存有效订阅')
    ok(await push.subscriptionCount() === 1, '订阅计数为 1')

    const { join } = await import('node:path')
    const restarted = new mod.RemoteWebPush(dir)
    const { default: io } = await import('node:fs/promises')
    const { syncBuiltinESMExports } = await import('node:module')
    const original = io.readFile
    let injected = false
    io.readFile = async (file, ...args) => {
      if (!injected && file === join(dir, 'remote-web-push.json')) {
        injected = true
        throw Object.assign(new Error('synthetic EIO'), { code: 'EIO' })
      }
      return original(file, ...args)
    }
    syncBuiltinESMExports()
    try {
      await restarted.vapidPublicKey().catch(() => undefined)
    } finally {
      io.readFile = original
      syncBuiltinESMExports()
    }
    const unchanged = await restarted.vapidPublicKey() === key1
    const subscriptions = await new mod.RemoteWebPush(dir).subscriptionCount()
    ok(injected && unchanged && subscriptions === 1, '读取公钥不能更换推送身份或抹掉已有订阅', JSON.stringify({ injected, unchanged, subscriptions }))
    const file = join(dir, 'remote-web-push.json')
    const stored = JSON.parse(await io.readFile(file, 'utf8'))
    stored.subscriptions.broken = null
    await io.writeFile(file, JSON.stringify(stored))
    const recovered = new mod.RemoteWebPush(dir)
    ok(await recovered.vapidPublicKey() === key1 && await recovered.subscriptionCount() === 1 &&
      (await io.readdir(dir)).some(name => name.includes('.corrupt-')) &&
      !Object.hasOwn(JSON.parse(await io.readFile(file, 'utf8')).subscriptions, 'broken'), '坏订阅先留底再移除，身份与有效订阅不变')
    const restored = await io.readFile(file, 'utf8')
    stored.vapid.publicKey = 'invalid'
    const broken = JSON.stringify(stored)
    await io.writeFile(file, broken)
    ok(await new mod.RemoteWebPush(dir).vapidPublicKey().then(() => false, () => true) &&
      await io.readFile(file, 'utf8') === broken, '推送身份损坏时不恢复空表、不更换身份')
    await io.writeFile(file, restored)
    await push.notify(approvalNotice)
    await push.notify(approvalNotice)
    ok(sent.length === 1, '短时间内相同 tag 自动去重，不重复轰炸')
    ok(sent[0].headers['content-encoding'] === 'aes128gcm', '发送带 aes128gcm 头')

    // 410 Gone removes stale subscription automatically
    nextStatus = 410
    await push.notify({ ...approvalNotice, tag: 'approval:2' })
    ok(await push.subscriptionCount() === 0, '收到 410 Gone 自动清理失效订阅')

    await push.resetVapidKeys()
    const key2 = await push.vapidPublicKey()
    ok(key2 !== key1, '重置 VAPID 密钥后公钥更换')
  })
})
