import './lib/test-isolate.mjs'
import { importTestOutput } from './lib/test-bundle.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'yan-relay-store-'))
const outfile = join(root, 'relay.mjs')
const { RelayBridge, RelayBridgeStore } = await importTestOutput({
  stdin: { contents: "export * from './src/main/relay-bridge/index'; export * from './src/main/relay-bridge/store'", resolveDir: process.cwd(), loader: 'ts' },
  outfile,
  logLevel: 'error'
})

try {
  const dir = join(root, 'data')
  const store = new RelayBridgeStore(dir)
  const file = join(dir, 'relay-bridge.json')
  await store.secret()
  const pair = store.startPairing('phone')
  const paired = await store.authenticate('client-key', '测试手机', pair.code)
  assert.equal(paired.ok, true)
  const id = paired.client.id

  rmSync(file)
  mkdirSync(file)
  await assert.rejects(store.revoke(id), '目标被占用时撤销报错，不假装成功')
  rmSync(file, { recursive: true })

  assert.equal(await store.isActive(id), false, '写盘失败后内存里仍是已撤销')
  const second = store.startPairing('phone')
  const again = await store.authenticate('other-key', '另一台', second.code)
  assert.equal(again.ok, true, '一次写盘失败后还能继续保存')
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  assert.ok(saved.clients.find((client) => client.id === id)?.revokedAt, '之后的保存把撤销记录写进磁盘')
  console.log('✓ 写盘失败一次后不再永久失败，撤销记录最终落盘')

  const reopened = new RelayBridgeStore(dir)
  assert.equal(await reopened.isActive(id), false, '重启后设备仍是撤销状态')
  console.log('✓ 重启后撤销仍然有效')

  const oldDir = join(root, 'old')
  mkdirSync(oldDir)
  const oldClient = { id: 'old-1', key: 'A'.repeat(87), name: '旧手机', kind: 'phone', addedAt: 1, lastSeenAt: 1, revokedAt: null, pairedAt: 1, pendingUntil: null }
  writeFileSync(join(oldDir, 'relay-bridge.json'), JSON.stringify({ version: 1, secret: 'old-room-secret', hostKey: { kty: 'EC', crv: 'P-256', d: 'x', x: 'x', y: 'y' }, clients: [oldClient] }))
  const migrated = new RelayBridgeStore(oldDir)
  let notified = 0
  migrated.onMigrated = () => { notified += 1 }
  assert.equal(await migrated.secret(), 'old-room-secret', '旧版存储升级后保留中继房间')
  assert.equal((await migrated.hostKey()).raw.length, 32, '升级后换成 32 字节 X25519 主机密钥')
  assert.deepEqual(await migrated.list(), [], '旧的 P-256 配对全部清空，需重新配对')
  assert.equal(notified, 1, '升级时提示一次')
  const savedNew = JSON.parse(readFileSync(join(oldDir, 'relay-bridge.json'), 'utf8'))
  assert.equal(savedNew.version, 2)
  assert.equal(savedNew.hostKey.crv, 'X25519')
  const reread = new RelayBridgeStore(oldDir)
  reread.onMigrated = () => { notified += 1 }
  assert.equal((await reread.hostKey()).raw.length, 32)
  assert.equal(notified, 1, '再次启动不再重复升级')
  console.log('✓ 旧版 P-256 存储自动升级为 X25519：保留房间、清空配对、只提示一次')

  // Windows 上杀毒或索引软件会短暂占住文件，改名要等一等再试
  {
    const { createCredentialVault } = await importTestOutput({
      stdin: { contents: "export { createCredentialVault } from './src/main/credential-vault'", resolveDir: process.cwd(), loader: 'ts' },
      outfile: join(root, 'vault.mjs'), external: ['electron'], logLevel: 'error'
    })
    const vault = createCredentialVault({
      cipher: { available: async () => true, encrypt: async (text) => Buffer.from(text).reverse(), decrypt: async (data) => ({ text: Buffer.from(data).reverse().toString(), stale: false }) },
      plaintext: () => false, log: () => undefined
    })
    const sealed = join(root, 'relay-bridge.json')
    await vault.write(sealed, '{"v":1}')
    const fs = (await import('node:fs/promises')).default
    const { syncBuiltinESMExports } = await import('node:module')
    const rename = fs.rename
    let busy = 2
    fs.rename = async (from, to) => {
      if (to === sealed && busy-- > 0) throw Object.assign(new Error('locked'), { code: 'EPERM' })
      return rename(from, to)
    }
    syncBuiltinESMExports()
    try { await vault.write(sealed, '{"v":2}') } finally { fs.rename = rename; syncBuiltinESMExports() }
    assert.equal(await vault.read(sealed), '{"v":2}')
    console.log('✓ 远程配对文件被短暂占用时会重试，不丢这次保存')
  }

  // 换身份没写成：旧身份还有效，直连和中继都要接回来
  {
    const hosts = new Set()
    class Socket { constructor() { hosts.add(this) } addEventListener() {} close() { hosts.delete(this) } }
    const live = new RelayBridge(join(root, 'reset'), { WebSocket: Socket, target: () => null, startYanPairing: () => ({ code: 'x', expiresAt: 0 }) })
    try {
      await live.prepare()
      await live.apply({ enabled: true, url: 'http://127.0.0.1' })
      const identity = await live.identity()
      live.store.save = async () => { throw new Error('EBUSY') }
      await assert.rejects(live.resetIdentity(), /EBUSY/)
      assert.equal(await live.identity(), identity)
      assert.ok(live.key, '直连仍可接入')
      assert.equal(hosts.size, 1, '中继重新连上')
      console.log('✓ 更换主机身份失败时，远程连接照旧可用')
    } finally { live.stop() }
  }

  let closed = 0
  const bridge = {
    store: { revoke: async () => { throw new Error('EBUSY') } },
    sessions: [{ client: { id: 'x' }, close: () => { closed += 1 } }, { client: { id: 'y' }, close: () => { closed += 10 } }]
  }
  await assert.rejects(RelayBridge.prototype.revoke.call(bridge, 'x'), /EBUSY/)
  assert.equal(closed, 1, '写盘失败时也断开被撤销设备的在线连接，其他设备不受影响')
  console.log('✓ 写盘失败时仍断开被撤销设备')
} finally {
  rmSync(root, { recursive: true, force: true })
}
