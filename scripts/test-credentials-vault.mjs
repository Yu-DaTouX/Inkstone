import './lib/test-isolate.mjs'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile, chmod } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'
import { testModulePlugin } from './lib/test-module-stubs.mjs'

const jwt = (claims) => `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`
const fingerprint = (key) => createHash('sha256').update(key).digest('hex').slice(0, 16)
const DAY = 24 * 60 * 60 * 1000

function fakeSafeStorage() {
  const state = { available: true, failDecrypt: false, stale: false, encrypts: 0, decrypts: 0 }
  const scramble = (buffer) => Buffer.from(buffer.map((byte, index) => byte ^ (0x5a + (index % 7))))
  const safeStorage = {
    isAsyncEncryptionAvailable: async () => state.available,
    encryptStringAsync: async (text) => {
      if (!state.available) throw new Error('encryption unavailable')
      state.encrypts++
      return Buffer.concat([Buffer.from('FAKE1'), scramble(Buffer.from(text, 'utf8'))])
    },
    decryptStringAsync: async (data) => {
      state.decrypts++
      if (!state.available || state.failDecrypt) throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.')
      const buffer = Buffer.from(data)
      if (buffer.subarray(0, 5).toString() !== 'FAKE1') throw new Error('bad header')
      return { result: scramble(buffer.subarray(5)).toString('utf8'), shouldReEncrypt: state.stale }
    }
  }
  return { state, safeStorage }
}

const electronStub = testModulePlugin('fake-electron', {
  namespace: "fake-electron",
  imports: [[/^electron$/, 'electron']],
  load: () => ({
      contents: 'const e = globalThis.__fakeElectron; export const app = e.app; export const BrowserWindow = e.BrowserWindow; export const dialog = e.dialog; export const nativeTheme = e.nativeTheme; export const safeStorage = e.safeStorage; export const net = e.net; export const session = e.session; export const shell = e.shell; export default e;'
    })
})

async function exists(path) {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

async function errorOf(work) {
  try {
    await work()
    return null
  } catch (error) {
    return error
  }
}

function aclEntries(path) {
  const acl = execFileSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe'), [path], { encoding: 'utf8', windowsHide: true })
  return { acl, entries: acl.split(/\r?\n/).map((line) => line.replace(path, '').trim()).filter((line) => /:\(/.test(line)) }
}

async function storeTests(ok, compile, root) {
  const piDir = join(root, 'pi')
  const yanDir = join(root, 'yan')
  await mkdir(piDir, { recursive: true })
  await mkdir(yanDir, { recursive: true })
  process.env.YAN_PI_DIR = piDir
  process.env.YAN_DATA_DIR = yanDir
  delete process.env.YAN_PLAINTEXT_CREDENTIALS
  delete process.env.PORTABLE_EXECUTABLE_DIR
  process.env.CODEX_HOME = join(root, 'codex-home')
  process.env.CLAUDE_CONFIG_DIR = join(root, 'claude-home')
  const fake = fakeSafeStorage()
  const userData = join(root, 'electron')
  await mkdir(userData, { recursive: true })
  globalThis.__fakeElectron = {
    app: { whenReady: async () => undefined, getPath: (name) => (name === 'userData' ? userData : root) },
    safeStorage: fake.safeStorage,
    shell: { openExternal: async () => undefined, trashItem: async () => undefined },
    net: { fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }) }
  }
  const m = await compile(null, {
    stdin: {
      contents: [
        "export * as pool from './src/main/api-key-pool'",
        "export * as codex from './src/main/codex-accounts'",
        "export * as oauth from './src/main/oauth-accounts'",
        "export * as image from './src/main/image-config'",
        "export * as search from './src/main/search/config'",
        "export * as relay from './src/main/relay-bridge/store'",
        "export { createRemoteComputers } from './src/main/remote-computers'",
        "export * as quota from './src/main/account-quota'",
        "export * as vault from './src/main/credential-vault'",
        "export * from './src/shared/credential-vault'"
      ].join('\n'),
      resolveDir: process.cwd(),
      loader: 'ts'
    },
    plugins: [electronStub]
  })
  const authFile = join(piDir, 'auth.json')
  const raw = (name) => readFile(join(yanDir, name), 'utf8')
  const logText = () => readFile(join(yanDir, 'credential-vault.log'), 'utf8')

  ok((await m.search.setSearchKey('context7', 'ctx-pending-0000')).ok, 'Local State 还没落盘时写入照常成功')
  ok((await raw('search-config.json')).includes('ctx-pending-0000'), 'Local State 磁盘上没有 os_crypt 密钥时这次仍写明文')
  ok((await m.search.setSearchKey('context7', 'ctx-pending-0001')).ok && (await raw('search-config.json')).includes('ctx-pending-0001'), '密钥仍未落盘时继续明文')
  ok((await logText()).split('\n').filter((line) => line.includes('plaintext-pending')).length === 1, '密钥未落盘只记一次日志')
  const localKey = 'RFBBUEkAAAA='
  await writeFile(join(userData, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: localKey } }))

  const apiKey = 'sk-vault-test-AAAA1111'
  ok((await m.pool.addApiKey('deepseek', apiKey, '测试')).ok, '添加 API key 成功')
  ok(!(await raw('api-keys.json')).includes(apiKey), 'api-keys.json 落盘不含明文 key')
  ok((await raw('api-keys.json')).startsWith(`inkstone-sealed:v1:${fingerprint(localKey)}:`), '密文头记录 Local State 里 encrypted_key 的指纹')
  ok(JSON.parse(await readFile(authFile, 'utf8')).deepseek.key === apiKey, 'pi 的 auth.json 仍按原生明文格式写入')
  ok((await m.pool.listApiKeyPools()).deepseek?.length === 1, '加密后的 key 列表能正常读回')

  const codexAccess = jwt({ 'https://api.openai.com/auth': { chatgpt_account_id: 'acct-vault', chatgpt_user_id: 'user-vault' }, 'https://api.openai.com/profile': { email: 'vault@example.com' } })
  const codexRefresh = 'codex-refresh-SECRET-2222'
  const auth = JSON.parse(await readFile(authFile, 'utf8'))
  auth['openai-codex'] = { type: 'oauth', access: codexAccess, refresh: codexRefresh, expires: Date.now() + 3600_000, accountId: 'acct-vault' }
  const xaiAccess = jwt({ sub: 'xai-user', email: 'x@example.com' })
  auth.xai = { type: 'oauth', access: xaiAccess, refresh: 'xai-refresh-SECRET-3333', expires: Date.now() + 3600_000 }
  await writeFile(authFile, JSON.stringify(auth))
  ok(!!(await m.codex.captureActiveCodexAccount()), '保存当前 ChatGPT 账号')
  const codexRaw = await raw('codex-accounts.json')
  ok(!codexRaw.includes(codexRefresh) && !codexRaw.includes(codexAccess), 'codex-accounts.json 落盘不含 access/refresh')
  ok((await m.codex.listCodexAccounts()).length === 1, '加密后的 ChatGPT 账号能读回')
  ok(!!(await m.oauth.captureActiveOAuthAccount('xai')), '保存当前 xAI 订阅账号')
  const oauthRaw = await raw('oauth-accounts.json')
  ok(!oauthRaw.includes('xai-refresh-SECRET-3333') && !oauthRaw.includes(xaiAccess), 'oauth-accounts.json 落盘不含 access/refresh')
  ok((await m.oauth.listOAuthAccounts()).xai?.length === 1, '加密后的订阅账号能读回')
  const encryptsBefore = fake.state.encrypts
  await m.oauth.captureActiveOAuthAccount('xai')
  ok(fake.state.encrypts === encryptsBefore && (await raw('oauth-accounts.json')) === oauthRaw, '内容没变时不重写文件')

  const imageKey = 'sk-image-SECRET-4444'
  ok((await m.image.setImageKey('openai', imageKey)).ok, '保存生图 key')
  ok(!(await raw('image-config.json')).includes(imageKey), 'image-config.json 落盘不含明文 key')
  await m.image.refreshImageConfig()
  ok(m.image.imageFileKey('openai') === imageKey, '生图 key 能读回')

  const searchKey = 'tvly-SECRET-5555'
  ok((await m.search.setSearchKey('tavily', searchKey)).ok, '保存搜索 key')
  ok(!(await raw('search-config.json')).includes(searchKey), 'search-config.json 落盘不含明文 key')
  ok((await m.search.resolveSearchKey('tavily')) === searchKey, '搜索 key 能读回')

  const relay = new m.relay.RelayBridgeStore(yanDir)
  const secret = await relay.secret()
  const legacyFile = join(userData, 'computers.json')
  const controllerFile = join(yanDir, 'remote-computers.json')
  const controller = () => m.createRemoteComputers({ file: controllerFile, legacyFile, sshDir: join(userData, 'ssh') })
  const pairing = { id: 'paired', token: 'fixture-token', deviceId: 'dev', computerName: 'fixture', deviceName: 'fixture',
    relay: { hostKey: 'a'.repeat(43), clientKey: 'b'.repeat(43), join: 'wss://a.test', backups: ['wss://b.test'] } }
  await writeFile(legacyFile, JSON.stringify({ v: 1, computers: [pairing] }))
  const restored = await controller().connections()
  const savedController = await raw('remote-computers.json')
  ok(restored[0]?.relay.backups[0] === 'wss://b.test' && !(await exists(legacyFile)) &&
    savedController.startsWith('inkstone-sealed:') && !savedController.includes(pairing.token) && !savedController.includes(pairing.relay.clientKey),
    '控制端旧文件迁移后回读一致，令牌和隧道私钥不明文落盘，移除旧文件')
  const relayRaw = await raw('relay-bridge.json')
  ok(!relayRaw.includes(secret) && !relayRaw.includes('"d"'), 'relay-bridge.json 落盘不含中继密钥与主机私钥')
  ok((await new m.relay.RelayBridgeStore(yanDir).secret()) === secret, '重新打开中继存储读回同一密钥')

  const legacy = { version: 1, providers: { openai: [{ id: 'k1', label: '旧', key: 'sk-legacy-PLAIN-6666', addedAt: 1 }] } }
  const legacyText = JSON.stringify(legacy, null, 2) + '\n'
  await writeFile(join(yanDir, 'api-keys.json'), legacyText)
  await chmod(join(yanDir, 'api-keys.json'), 0o600).catch(() => undefined)
  const legacyMode = (await stat(join(yanDir, 'api-keys.json'))).mode
  ok((await m.pool.listApiKeyPools()).openai?.length === 1, '旧明文 api-keys.json 照常读取')
  ok((await raw('api-keys.json')) === legacyText, '只读取时不改写旧明文文件')
  ok((await m.pool.renameApiKey('openai', 'k1', '改名')).ok, '旧明文文件上做一次写入')
  ok(!(await raw('api-keys.json')).includes('sk-legacy-PLAIN-6666'), '下次写入后旧明文文件转成密文')
  const backups = (await readdir(yanDir)).filter((name) => name.startsWith('api-keys.json.plaintext-') && name.endsWith('.bak'))
  ok(backups.length === 1, '改写前在同目录留下带时间戳的明文备份', backups.join(','))
  const backupPath = join(yanDir, backups[0])
  ok((await readFile(backupPath, 'utf8')) === legacyText, '备份内容与原文件一致')
  const log = await logText()
  ok(log.includes(backupPath), '备份路径记进日志')
  if (process.platform === 'win32') {
    ok(log.includes(`backup-acl ${backupPath}`), '备份权限收紧到当前用户并记日志', log)
    const { acl, entries } = aclEntries(backupPath)
    const me = execFileSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'whoami.exe'), { encoding: 'utf8', windowsHide: true }).trim().toLowerCase()
    const principals = entries.map((line) => line.replace(/:(\([^)]*\))+$/, '').trim().toLowerCase())
    const allowed = new Set([me, 'nt authority\\system', 'builtin\\administrators'])
    ok(principals.length > 0 && principals.includes(me) && principals.every((name) => allowed.has(name)) && entries.every((line) => !line.includes('(I)')), 'Windows 上备份的 ACL 只剩当前用户与系统本身、非继承的完全控制', `${me}\n${acl}`)
  } else {
    ok((await stat(backupPath)).mode === legacyMode, '备份权限与原文件一致')
  }
  ok(!log.includes('sk-legacy-PLAIN-6666') && !log.includes(apiKey), '日志不含密钥')
  ok((await m.pool.renameApiKey('openai', 'k1', '再改')).ok && (await readdir(yanDir)).filter((name) => name.startsWith('api-keys.json.plaintext-')).length === 1, '已是密文时再写入不再重复备份')
  const allBackups = (await readdir(yanDir)).filter((name) => name.includes('.json.plaintext-') && name.endsWith('.bak'))
  ok((await m.vault.listCredentialBackups(yanDir)).length === allBackups.length && allBackups.length === 2, '设置页能列出明文备份数量（api-keys 与 search-config 各一份）', allBackups.join(','))

  const sealedBefore = await raw('api-keys.json')
  let parsedSealed = true
  try { JSON.parse(sealedBefore) } catch { parsedSealed = false }
  ok(!parsedSealed, '密文文件不是 JSON，旧版本读到会按损坏拒绝写入而不是当成空列表')
  fake.state.failDecrypt = true
  const listError = (await errorOf(() => m.pool.listApiKeyPools()))?.message ?? ''
  ok(listError.includes('api-keys.json') && /解密|decrypt/i.test(listError), '解密失败时报出明确错误并指明文件', listError)
  ok(listError.includes(backups[0]), '错误里给出可恢复的备份路径', listError)
  const add = await m.pool.addApiKey('openai', 'sk-should-not-write')
  ok(!add.ok, '解密失败时拒绝写入 key 列表')
  ok((await raw('api-keys.json')) === sealedBefore, '解密失败时不清空、不覆盖原文件')
  const imageBefore = await raw('image-config.json')
  ok(!(await m.image.setImageKey('google', 'g-key-should-not-write')).ok, '解密失败时生图配置拒绝写入')
  ok((await raw('image-config.json')) === imageBefore, '生图配置原文件不变')
  const searchBefore = await raw('search-config.json')
  ok(!(await m.search.setSearchKey('brave', 'brave-should-not-write')).ok, '解密失败时搜索配置拒绝写入')
  ok((await raw('search-config.json')) === searchBefore, '搜索配置原文件不变')
  const codexBefore = await raw('codex-accounts.json')
  ok(!(await m.codex.clearCodexAccounts()).ok && (await raw('codex-accounts.json')) === codexBefore, '解密失败时清空账号也被拒绝，原文件不变')
  const oauthBefore = await raw('oauth-accounts.json')
  const authBefore = await readFile(authFile, 'utf8')
  const captureError = await errorOf(() => m.oauth.captureActiveOAuthAccount('xai'))
  ok(captureError?.name === 'CredentialVaultError', '订阅账号文件解不开时保存当前账号报凭据错误', String(captureError))
  const oauthKey = (await m.oauth.oauthAccountTargets('xai').catch(() => []))[0]?.key ?? 'oauth:xai:any'
  const switched = await m.oauth.switchOAuthAccount('xai', oauthKey)
  ok(!switched.ok && /oauth-accounts\.json/.test(switched.error ?? ''), '订阅账号文件解不开时切换账号被拒绝并指明文件', JSON.stringify(switched))
  ok((await raw('oauth-accounts.json')) === oauthBefore && (await readFile(authFile, 'utf8')) === authBefore, '切换被拒时订阅账号文件与 auth.json 都不变')
  const unreadableController = await errorOf(() => controller().list())
  ok(unreadableController?.name === 'CredentialVaultError' && await raw('remote-computers.json') === savedController, '解不开的控制端文件报错，不清空电脑')
  const relayError = (await errorOf(() => new m.relay.RelayBridgeStore(yanDir).secret()))?.message ?? ''
  ok(/relay-bridge\.json/.test(relayError), '中继存储解密失败时报错，不重新生成密钥', relayError)
  let ipcError = ''
  try { await m.codex.listCodexAccounts() } catch (error) { ipcError = `Error invoking remote method 'yan:codexAccounts': ${error.name}: ${error.message}` }
  ok(m.credentialVaultMessage(new Error(ipcError)) === ipcError.slice(ipcError.indexOf('CredentialVaultError: ') + 22), '界面从 IPC 错误里认出凭据解密失败并取出完整说明', ipcError)
  ok(m.credentialVaultMessage(new Error("Error invoking remote method 'yan:apiKeys': Error: EACCES")) === null && m.credentialVaultMessage(undefined) === null, '其他错误不当成凭据解密失败')
  const realFetch = globalThis.fetch
  globalThis.fetch = async () => new Response('{}', { status: 404 })
  try {
    m.quota.invalidateAccountQuotaReport()
    const brokenReport = await m.quota.accountQuotaReport()
    ok(brokenReport.credentialProblem === true, '额度报告标出账号凭据读取失败，不再静默', JSON.stringify(brokenReport))
    fake.state.failDecrypt = false
    m.quota.invalidateAccountQuotaReport()
    const fineReport = await m.quota.accountQuotaReport()
    ok(fineReport.credentialProblem === undefined, '能解密时额度报告不带这个标记')
  } finally {
    globalThis.fetch = realFetch
  }
  fake.state.failDecrypt = false

  const imagePath = join(yanDir, 'image-config.json')
  const imageSealed = await raw('image-config.json')
  await rm(imagePath)
  await mkdir(imagePath)
  const dirResult = await m.image.setImageKey('google', 'g-key-dir')
  ok(!dirResult.ok && /EISDIR|EPERM|illegal operation|directory/i.test(dirResult.error ?? ''), '生图配置读到非「不存在」的错误（路径是目录）时拒绝写入，不当空配置', JSON.stringify(dirResult))
  ok((await stat(imagePath)).isDirectory(), '出错时不动原路径')
  await rm(imagePath, { recursive: true })
  await writeFile(imagePath, '{"keys":{"openai":"sk-half')
  const corruptResult = await m.image.setImageKey('google', 'g-key-corrupt')
  ok(!corruptResult.ok && corruptResult.error?.includes('image-config.json'), '生图配置 JSON 损坏时拒绝写入并指明文件', JSON.stringify(corruptResult))
  ok((await raw('image-config.json')) === '{"keys":{"openai":"sk-half', '生图配置损坏时原文件不变')
  ok((await raw('image-config.json.corrupt.bak')) === '{"keys":{"openai":"sk-half', '生图配置损坏时留 .corrupt.bak 副本')
  await m.image.refreshImageConfig()
  ok(m.image.imageFileKey('openai') === undefined, '只读刷新遇到损坏文件仍按空配置显示，不抛错')
  await writeFile(imagePath, imageSealed)
  const searchPath = join(yanDir, 'search-config.json')
  const searchSealed = await raw('search-config.json')
  await writeFile(searchPath, '[1,2]')
  const searchCorrupt = await m.search.setSearchKey('brave', 'brave-corrupt')
  ok(!searchCorrupt.ok && (await raw('search-config.json')) === '[1,2]' && (await raw('search-config.json.corrupt.bak')) === '[1,2]', '搜索配置不是对象时拒绝写入、原文件不变并留 .corrupt.bak', JSON.stringify(searchCorrupt))
  await writeFile(searchPath, searchSealed)

  fake.state.available = false
  const unavailableError = (await errorOf(() => m.pool.listApiKeyPools()))?.message ?? ''
  ok(/api-keys\.json/.test(unavailableError), '读到密文但加密不可用时报错', unavailableError)
  ok((await raw('api-keys.json')) === sealedBefore, '加密不可用时密文文件保持原样')
  await writeFile(join(yanDir, 'search-config.json'), JSON.stringify({ braveKey: 'brave-plain-7777' }))
  ok((await m.search.setSearchKey('tavily', 'tvly-plain-8888')).ok, '加密不可用时新写入照常成功（不掉登录）')
  ok((await raw('search-config.json')).includes('tvly-plain-8888'), '加密不可用时退回明文保存')
  ok((await m.search.resolveSearchKey('tavily')) === 'tvly-plain-8888', '明文退回后能读回')
  ok((await logText()).split('\n').filter((line) => line.includes('plaintext-fallback')).length === 1, '加密不可用只记一次警告')
  fake.state.available = true
}

async function vaultTests(ok, compile, root) {
  const dir = join(root, 'vault')
  await mkdir(dir, { recursive: true })
  const v = await compile(null, {
    stdin: { contents: "export * from './src/main/credential-vault'\nexport { atomicWriteFile } from './src/main/atomic-write'", resolveDir: process.cwd(), loader: 'ts' },
    plugins: [electronStub]
  })
  const KEY_A = 'aaaaaaaaaaaaaaaa'
  const KEY_B = 'bbbbbbbbbbbbbbbb'
  const make = (options = {}) => {
    const fake = options.fake ?? fakeSafeStorage()
    const lines = []
    const state = { keyId: options.keyId ?? KEY_A, plaintext: false }
    const vault = v.createCredentialVault({
      cipher: v.safeStorageCipher(async () => fake.safeStorage, async () => state.keyId),
      plaintext: () => state.plaintext,
      log: (file, line) => lines.push(line),
      ...(options.restrict ? { restrict: options.restrict } : {}),
      ...(options.io ? { io: options.io } : {}),
      ...(options.now ? { now: options.now } : {})
    })
    return { vault, fake, lines, state }
  }
  const { vault, fake, lines, state } = make()
  const migrating = join(dir, 'remote-computers.json')
  const legacyText = '{"computers":[]}'
  await writeFile(migrating, legacyText)
  const damagedStage = make({ io: { atomicWrite: (target, content) => writeFile(target, content + 'truncated') } })
  ok(!!await errorOf(() => damagedStage.vault.read(migrating)) && await readFile(migrating, 'utf8') === legacyText, '迁移暂存密文回读错误时保留原文')
  await rm(migrating)
  const file = join(dir, 'a.json')
  const other = join(dir, 'b.json')
  const broken = join(dir, 'c.json')
  const missing = join(dir, 'missing.json')

  ok((await vault.read(missing)) === null, '文件不存在时读到 null')
  await writeFile(file, '{"k":"plain-a"}\n')
  await writeFile(other, '{"k":"plain-b"}\n')
  await writeFile(broken, '{not json')
  for (const leftover of ['a.json.corrupt.bak', 'a.json.corrupt-1731000000000.bak', 'a.json.0123456789abcdef.corrupt', 'a.json.4321.tmp', 'a.json.4321.0b5c7a1e-2f3d-4c5b-9a8e-1f2e3d4c5b6a.tmp', 'a.json.0b5c7a1e-2f3d-4c5b-9a8e-1f2e3d4c5b6a.bak']) {
    await writeFile(join(dir, leftover), '{"k":"old-plain"}')
  }
  ok((await vault.read(file)) === '{"k":"plain-a"}\n', '明文文件照常读取')

  await vault.sweep([file, other, broken, missing])
  ok(!(await readFile(file, 'utf8')).includes('plain-a') && !(await readFile(other, 'utf8')).includes('plain-b'), '启动迁移把明文凭据文件转成密文')
  ok((await readFile(file, 'utf8')).startsWith(`inkstone-sealed:v1:${KEY_A}:`), '密文头带当前密钥指纹')
  ok((await readFile(broken, 'utf8')) === '{not json', '迁移跳过不是 JSON 的文件，不动它')
  ok(!(await exists(missing)), '迁移不会凭空创建文件')
  ok((await vault.read(file)) === '{"k":"plain-a"}\n', '迁移后读回原文')
  ok(lines.filter((line) => line.startsWith('backup ')).length === 2, '每个被迁移的文件都记了备份日志')
  const legacyLines = lines.filter((line) => line.startsWith('legacy-copy '))
  ok(legacyLines.length === 6, '迁移时把旧版本留下的 6 类明文副本列进日志', legacyLines.join('\n'))
  ok((await readdir(dir)).filter((name) => name.startsWith('a.json.') && !name.includes('.plaintext-')).length === 6, '旧明文副本只记日志，不删除')

  const fresh = join(dir, 'fresh.json')
  await vault.write(fresh, '{"k":"fresh"}')
  ok(!(await readFile(fresh, 'utf8')).includes('fresh"'), '新文件直接写成密文')
  ok(!(await readdir(dir)).some((name) => name.startsWith('fresh.json.plaintext-')), '新文件没有旧明文，不产生备份')
  const encrypts = fake.state.encrypts
  await vault.write(fresh, '{"k":"fresh"}')
  ok(fake.state.encrypts === encrypts, '内容没变时跳过重写')

  const sealed = await readFile(file, 'utf8')
  await writeFile(file, sealed.replace(/^inkstone-sealed:v1:/, 'inkstone-sealed:v9:'))
  const newer = (await errorOf(() => vault.read(file)))?.message ?? ''
  ok(newer.length > 0 && (await readFile(file, 'utf8')).startsWith('inkstone-sealed:v9:'), '更新版本格式的密文报错且不改动', newer)
  ok(!!(await errorOf(() => vault.write(file, '{}'))) && (await readFile(file, 'utf8')).startsWith('inkstone-sealed:v9:'), '不认识的密文格式拒绝覆盖')
  for (const [label, damaged] of [['截断', sealed.slice(0, Math.floor(sealed.length / 2))], ['摘要不符', sealed.replace(/:([A-Za-z0-9+/=]+)\n$/, (all, body) => `:${body.slice(0, -4)}AAAA\n`)], ['缺字段', `inkstone-sealed:v1:${KEY_A}\n`]]) {
    await writeFile(file, damaged)
    const error = await errorOf(() => vault.read(file))
    ok(error instanceof v.CredentialVaultError && error.message.includes('文件已损坏') && !error.message.includes('密钥已变化'), `密文${label}时报「文件已损坏」而不是密钥变化`, error?.message)
    ok(!!(await errorOf(() => vault.write(file, '{"k":"x"}'))) && (await readFile(file, 'utf8')) === damaged, `密文${label}时拒绝覆盖`)
  }
  await writeFile(file, sealed)
  ok((await vault.read(file)) === '{"k":"plain-a"}\n' && !lines.some((line) => line.startsWith('write-held')), '用户发起的写入被拒后直接丢弃，不留在内存补写')
  const resealed = await readFile(file, 'utf8')

  fake.state.failDecrypt = true
  const failure = await errorOf(() => vault.read(file))
  ok(failure instanceof v.CredentialVaultError && failure.file === file && failure.message.includes('解密失败'), '解密失败抛出 CredentialVaultError')
  const userRefused = await errorOf(() => vault.write(file, '{"k":"user-change"}'))
  ok(userRefused instanceof v.CredentialVaultError && userRefused.message.includes('这次修改未保存') && (await readFile(file, 'utf8')) === resealed, '用户发起的写入被拒时错误写明「未保存」，原文件不变', userRefused?.message)
  ok(!!(await errorOf(() => vault.write(file, '{"k":"overwrite"}', { background: true }))) && (await readFile(file, 'utf8')) === resealed, '无法解密的密文文件拒绝覆盖（后台写入）')
  await vault.sweep([file])
  ok((await readFile(file, 'utf8')) === resealed, '迁移遇到无法解密的文件不改动')
  fake.state.failDecrypt = false
  ok((await vault.read(file)) === '{"k":"overwrite"}', '解开后先把之前被拒的那次写入补写上，读到的是新内容')
  ok(!(await readFile(file, 'utf8')).includes('overwrite') && lines.some((line) => line.startsWith('write-held')) && lines.some((line) => line.startsWith('held-written')), '后台写入被拒时留在内存，能解开时以密文补写并记日志；用户写入不补写')
  await vault.write(file, '{"k":"plain-a"}\n')

  state.keyId = KEY_B
  const changed = await errorOf(() => vault.read(file))
  ok(changed instanceof v.CredentialVaultError && changed.message.includes('加密密钥已变化') && fake.state.decrypts > 0, 'Local State 指纹变了报「加密密钥已变化」', changed?.message)
  const decryptsBefore = fake.state.decrypts
  await errorOf(() => vault.read(file))
  ok(fake.state.decrypts === decryptsBefore, '指纹不符时不去解密（避免把密钥问题说成别的）')
  const sealedA = await readFile(file, 'utf8')
  ok(!!(await errorOf(() => vault.write(file, '{"k":"new-refresh-token"}', { background: true }))) && (await readFile(file, 'utf8')) === sealedA, '密钥变化时拒绝写入，原文件不变')
  await vault.sweep([file])
  ok((await readFile(file, 'utf8')) === sealedA, '密钥变化时启动迁移也不动文件')
  state.keyId = KEY_A
  ok((await vault.read(file)) === '{"k":"new-refresh-token"}', '密钥恢复后补写被拒的新内容（新 refresh token 不丢）')
  await rm(file)
  state.keyId = KEY_B
  await vault.write(file, '{"k":"b"}')
  state.keyId = KEY_A
  await errorOf(() => vault.write(file, '{"k":"held-then-removed"}', { background: true }))
  await rm(file)
  ok((await vault.read(file)) === null && lines.some((line) => line.startsWith('held-dropped')), '文件被移走后丢弃内存里的待写内容并记日志')
  await vault.write(file, '{"k":"plain-a"}\n')

  let release = () => undefined
  let gate = null
  const gated = make({ fake, io: { atomicWrite: async (target, content) => {
    if (gate) await gate
    await v.atomicWriteFile(target, content, { mode: 0o600, durable: true })
  } } })
  gated.state.keyId = KEY_A
  const mixed = join(dir, 'interleave.json')
  await gated.vault.write(mixed, '{"v":"start"}')
  gated.state.keyId = KEY_B
  await errorOf(() => gated.vault.write(mixed, '{"v":"background-old"}', { background: true }))
  gated.state.keyId = KEY_A
  gate = new Promise((done) => { release = done })
  const userWrite = gated.vault.write(mixed, '{"v":"user-new"}')
  const reading = gated.vault.read(mixed)
  await new Promise((done) => setTimeout(done, 50))
  gate = null
  release()
  await userWrite
  await reading
  ok((await gated.vault.read(mixed)) === '{"v":"user-new"}', '读与写交错：读到待补写内容时写入已经抢先完成，补写在锁内复查后放弃，不覆盖新写入')
  fake.state.stale = true
  gate = new Promise((done) => { release = done })
  const userWrite2 = gated.vault.write(mixed, '{"v":"user-newer"}')
  const reading2 = gated.vault.read(mixed)
  await new Promise((done) => setTimeout(done, 50))
  gate = null
  release()
  await userWrite2
  await reading2
  fake.state.stale = false
  ok((await gated.vault.read(mixed)) === '{"v":"user-newer"}', '读与写交错：重新加密前重读文件，文件已变就不写回旧内容')

  fake.state.stale = true
  const staleBefore = fake.state.encrypts
  ok((await vault.read(file)) === '{"k":"plain-a"}\n' && fake.state.encrypts === staleBefore + 1, 'decrypt 要求重新加密时读取后重新加密写回')
  await vault.sweep([file])
  ok(lines.some((line) => line.startsWith(`resealed ${file}`)), '启动迁移遇到要求重新加密的文件会重写并记日志')
  fake.state.stale = false

  const unavailable = fakeSafeStorage()
  unavailable.state.available = false
  const warnLines = []
  const plainVault = v.createCredentialVault({ cipher: v.safeStorageCipher(async () => unavailable.safeStorage), plaintext: () => false, log: (f, line) => warnLines.push(line) })
  const plainFile = join(dir, 'plain-only.json')
  await plainVault.write(plainFile, '{"k":"p1"}')
  await plainVault.write(plainFile, '{"k":"p2"}')
  ok((await readFile(plainFile, 'utf8')) === '{"k":"p2"}', '加密不可用时写明文')
  ok(warnLines.filter((line) => line.includes('plaintext-fallback')).length === 1, '加密不可用只警告一次')
  const noneVault = v.createCredentialVault({ cipher: v.safeStorageCipher(async () => null), plaintext: () => false, log: () => undefined })
  await noneVault.write(plainFile, '{"k":"p3"}')
  ok((await readFile(plainFile, 'utf8')) === '{"k":"p3"}', '没有 Electron（纯 node）时写明文')
  const throwing = fakeSafeStorage()
  throwing.safeStorage.encryptStringAsync = async () => { throw new Error('boom') }
  const throwVault = v.createCredentialVault({ cipher: v.safeStorageCipher(async () => throwing.safeStorage, async () => KEY_A), plaintext: () => false, log: () => undefined })
  await throwVault.write(plainFile, '{"k":"p4"}')
  ok((await readFile(plainFile, 'utf8')) === '{"k":"p4"}', '加密调用异常时退回明文，写入不失败')

  const guardedFile = join(dir, 'guarded.json')
  const guardedStorage = fakeSafeStorage()
  guardedStorage.state.stale = true
  const writeCounts = []
  const guardLines = []
  const guardOptions = {
    plaintext: () => false,
    log: (path, line) => guardLines.push(line),
    io: { atomicWrite: async (path, content) => { writeCounts.push(path); await v.atomicWriteFile(path, content) } }
  }
  const seed = v.createCredentialVault({ ...guardOptions, cipher: v.safeStorageCipher(async () => guardedStorage.safeStorage) })
  await seed.write(guardedFile, '{"k":"original"}')
  const original = await readFile(guardedFile)
  writeCounts.length = 0
  const pendingKey = v.createCredentialVault({
    ...guardOptions,
    cipher: v.safeStorageCipher(async () => guardedStorage.safeStorage, async () => undefined)
  })
  guardedStorage.safeStorage.encryptStringAsync = async () => { throw new Error('fixture encryption failure') }
  for (const [label, guard] of [['加密调用抛错', seed], ['没有可用密钥而拒绝加密', pendingKey]]) {
    for (const [operation, run] of [['写入', () => guard.write(guardedFile, '{"k":"new"}')], ['扫描重封', () => guard.sweep([guardedFile])]]) {
      const beforeLogs = guardLines.length
      const error = await errorOf(run)
      ok(error instanceof v.CredentialVaultError && error.file === guardedFile && error.message.includes('原密文保持不变'), `${label}：${operation}抛出明确的凭据错误`, error?.message)
      ok(writeCounts.length === 0 && (await readFile(guardedFile)).equals(original), `${label}：${operation}不调用写入且原始密文逐字节不变`)
      ok(guardLines.slice(beforeLogs).some((line) => line.startsWith('write-refused ')) && !guardLines.slice(beforeLogs).some((line) => /resealed|plaintext-pending|written in plaintext/.test(line)), `${label}：${operation}记拒绝日志，不记为成功或明文降级`)
    }
  }

  state.plaintext = true
  await vault.sweep([file, other, fresh])
  ok((await readFile(file, 'utf8')) === '{"k":"plain-a"}\n' && (await readFile(other, 'utf8')) === '{"k":"plain-b"}\n', '明文模式下启动迁移把密文写回明文')
  ok(JSON.parse(await readFile(fresh, 'utf8')).k === 'fresh', '写回后是旧版本能读的 JSON')
  await vault.write(file, '{"k":"after-rollback"}')
  ok((await readFile(file, 'utf8')) === '{"k":"after-rollback"}', '明文模式下新写入是明文')
  ok(lines.some((line) => line.startsWith('unsealed')), '写回明文记日志')
  state.plaintext = false
  const before = (await readdir(dir)).filter((name) => name.startsWith('a.json.plaintext-')).length
  await vault.write(file, '{"k":"again"}')
  ok((await readdir(dir)).filter((name) => name.startsWith('a.json.plaintext-')).length === before + 1, '关闭明文模式后再次加密前重新备份明文')
  ok((await vault.read(file)) === '{"k":"again"}', '重新加密后读回一致')

  ok(await v.localStateKeyFingerprint(async () => JSON.stringify({ os_crypt: { encrypted_key: 'RFBBUEkx' } })) === fingerprint('RFBBUEkx'), 'Local State 指纹是 encrypted_key 的 sha256 前 16 位')
  ok((await v.localStateKeyFingerprint(async () => JSON.stringify({ browser: {} }))) === undefined, 'Local State 里没有 os_crypt 判为未落盘')
  ok((await v.localStateKeyFingerprint(async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }) })) === undefined, 'Local State 文件不存在判为未落盘')
  ok((await v.localStateKeyFingerprint(async () => '{"os_crypt":')) === undefined, 'Local State 写到一半判为未落盘')
  const pending = make({ keyId: undefined })
  pending.state.keyId = undefined
  const pendingFile = join(dir, 'pending.json')
  await writeFile(pendingFile, '{"k":"pending-0"}')
  await pending.vault.sweep([pendingFile])
  await pending.vault.write(pendingFile, '{"k":"pending-1"}')
  ok((await readFile(pendingFile, 'utf8')) === '{"k":"pending-1"}', '密钥未落盘时迁移和写入都保持明文')
  ok(!(await readdir(dir)).some((name) => name.startsWith('pending.json.plaintext-')), '密钥未落盘时不产生备份')
  ok(pending.lines.filter((line) => line.startsWith('plaintext-pending')).length === 1, '密钥未落盘只记一次日志')
  pending.state.keyId = KEY_A
  await pending.vault.write(pendingFile, '{"k":"pending-2"}')
  ok((await readFile(pendingFile, 'utf8')).startsWith(`inkstone-sealed:v1:${KEY_A}:`) && (await pending.vault.read(pendingFile)) === '{"k":"pending-2"}', '密钥落盘后下次写入转成密文')

  const restrictedSizes = []
  const acl = make({ restrict: async (target) => { restrictedSizes.push((await stat(target)).size) } })
  const aclFile = join(dir, 'acl.json')
  await writeFile(aclFile, '{"k":"acl"}')
  await acl.vault.write(aclFile, '{"k":"acl-2"}')
  const aclBackup = (await readdir(dir)).find((name) => name.startsWith('acl.json.plaintext-'))
  ok(restrictedSizes.length === 1 && restrictedSizes[0] === 0, '先建空文件收紧权限，再写入备份内容')
  ok((await readFile(join(dir, aclBackup), 'utf8')) === '{"k":"acl"}', '收紧权限后写入的备份内容完整')
  ok(acl.lines.some((line) => line.startsWith(`backup-acl ${join(dir, aclBackup)}`)), '收紧权限记日志')
  const failAcl = make({ restrict: async () => { throw new Error('icacls denied') } })
  const failAclFile = join(dir, 'acl-fail.json')
  await writeFile(failAclFile, '{"k":"acl"}')
  await failAcl.vault.write(failAclFile, '{"k":"acl-3"}')
  ok((await readFile(failAclFile, 'utf8')).startsWith('inkstone-sealed:v1:') && failAcl.lines.some((line) => line.startsWith('backup-acl-failed') && line.includes('icacls denied')), '收紧权限失败只记日志，不阻断加密')
  ok(v.parseWhoamiSid('"win-pc\\someone","S-1-5-21-1111111111-2222222222-3333333333-1001"\r\n') === 'S-1-5-21-1111111111-2222222222-3333333333-1001' && v.parseWhoamiSid('nothing') === undefined, '从 whoami /user 输出取出当前用户 SID')

  const noBackup = make({ io: { createEmpty: async () => { throw new Error('disk full') } } })
  const noBackupFile = join(dir, 'no-backup.json')
  await writeFile(noBackupFile, '{"k":"nb"}')
  await noBackup.vault.write(noBackupFile, '{"k":"nb-2"}')
  ok((await readFile(noBackupFile, 'utf8')) === '{"k":"nb-2"}', '备份失败时这次退回明文写入')
  ok(noBackup.lines.some((line) => line.startsWith('backup-failed') && line.includes('disk full')) && !noBackup.lines.some((line) => line.startsWith('sealed')), '备份失败记日志，不加密')
  ok(!(await readdir(dir)).some((name) => name.startsWith('no-backup.json.plaintext-')), '备份失败不留半截备份')

  let crashOnce = true
  const crash = make({ io: { atomicWrite: async (target, content) => {
    if (crashOnce) {
      crashOnce = false
      throw new Error('simulated crash before rename')
    }
    await v.atomicWriteFile(target, content, { mode: 0o600, durable: true })
  } } })
  const crashFile = join(dir, 'crash.json')
  await writeFile(crashFile, '{"k":"before-crash"}')
  ok(!!(await errorOf(() => crash.vault.write(crashFile, '{"k":"after-crash"}'))), '备份后改名前出错时写入报错')
  ok((await readFile(crashFile, 'utf8')) === '{"k":"before-crash"}', '备份后改名前出错时原文件不变')
  const crashBackups = (await readdir(dir)).filter((name) => name.startsWith('crash.json.plaintext-'))
  ok(crashBackups.length === 1 && (await readFile(join(dir, crashBackups[0]), 'utf8')) === '{"k":"before-crash"}', '备份已完整留下')
  await crash.vault.write(crashFile, '{"k":"after-crash"}')
  ok((await crash.vault.read(crashFile)) === '{"k":"after-crash"}' && (await readFile(crashFile, 'utf8')).startsWith('inkstone-sealed:v1:'), '再次写入正常完成加密')

  const readOnly = join(dir, 'read-only.json')
  await writeFile(readOnly, '{"k":"ro"}')
  await chmod(readOnly, 0o444)
  if (process.platform === 'win32') {
    const probe = join(dir, 'probe.tmp')
    await writeFile(probe, 'x')
    const code = (await errorOf(() => rename(probe, readOnly)))?.code
    ok(code === 'EPERM', 'Windows 上改名覆盖只读文件会报 EPERM（atomic-write 走回退分支的前提）', String(code))
    await rm(probe, { force: true })
  }
  await vault.write(readOnly, '{"k":"ro-2"}')
  ok((await vault.read(readOnly)) === '{"k":"ro-2"}' && (await readFile(readOnly, 'utf8')).startsWith('inkstone-sealed:v1:'), '目标只读时 atomic-write 经回退分支仍能写入密文', `${await readFile(readOnly, 'utf8')} | ${(await readdir(dir)).filter((name) => name.startsWith('read-only')).join(',')} | ${lines.slice(-4).join(' / ')}`)

  const race = join(dir, 'race.json')
  await writeFile(race, '{"v":0}')
  await Promise.all([vault.sweep([race]), vault.write(race, '{"v":1}'), vault.write(race, '{"v":2}')])
  const raceBackups = (await readdir(dir)).filter((name) => name.startsWith('race.json.plaintext-'))
  ok((await vault.read(race)) === '{"v":2}' && raceBackups.length === 1 && (await readFile(join(dir, raceBackups[0]), 'utf8')) === '{"v":0}', '启动迁移与并发写入排队执行：最后一次写入生效，只备份一次原明文')
  const race2 = join(dir, 'race2.json')
  await writeFile(race2, '{"v":0}')
  await Promise.all([vault.write(race2, '{"v":1}'), vault.sweep([race2]), vault.write(race2, '{"v":3}')])
  ok((await vault.read(race2)) === '{"v":3}' && (await readdir(dir)).filter((name) => name.startsWith('race2.json.plaintext-')).length === 1, '写入先于迁移时迁移不重复备份、不覆盖新内容')

  ok(v.credentialFilesIn(dir).map((path) => path.slice(dir.length + 1)).sort().join(',') === 'api-keys.json,codex-accounts.json,image-config.json,oauth-accounts.json,relay-bridge.json,remote-computers.json,search-config.json', '启动迁移覆盖的凭据文件清单')
  ok(v.plaintextCredentialsRequested({ YAN_PLAINTEXT_CREDENTIALS: '1' }, [], false) && !v.plaintextCredentialsRequested({}, [], false) && !v.plaintextCredentialsRequested({ YAN_PLAINTEXT_CREDENTIALS: '0' }, [], false), 'YAN_PLAINTEXT_CREDENTIALS=1 打开明文模式')
  ok(v.plaintextCredentialsRequested({}, ['electron', '.', '--yan-plaintext-credentials'], false) && v.plaintextCredentialsRequested({}, ['--yan-plaintext-credentials=1'], false) && !v.plaintextCredentialsRequested({}, ['--yan-plaintext-credentials=0'], false), '命令行参数 --yan-plaintext-credentials 同样打开明文模式')
  ok(!v.plaintextCredentialsRequested({}, []), '便携版不再默认明文：只有明确要求才用明文')
  ok(
    !v.safeStorageBackendUsable('linux', 'basic_text') && !v.safeStorageBackendUsable('linux', 'unknown') && !v.safeStorageBackendUsable('linux', undefined) &&
      v.safeStorageBackendUsable('linux', 'gnome_libsecret') && v.safeStorageBackendUsable('linux', 'kwallet6') && v.safeStorageBackendUsable('win32', undefined),
    'Linux 只认真实密钥环：basic_text/unknown 按加密不可用处理，Windows 不受影响'
  )
}

async function portableLockTests(ok, compile, root) {
  const dir = join(root, 'portable')
  await mkdir(dir, { recursive: true })
  const v = await compile(null, {
    stdin: { contents: "export * from './src/main/credential-vault'; export { CredentialLock, MIN_PASSWORD_LENGTH } from './src/main/portable-credential-lock'", resolveDir: process.cwd(), loader: 'ts' },
    plugins: [electronStub]
  })
  const lines = []
  const lock = new v.CredentialLock(dir)
  const vault = v.createCredentialVault({ cipher: lock.cipher(), plaintext: () => false, log: (_file, line) => lines.push(line), plaintextBackups: false })
  const apiKeys = join(dir, 'api-keys.json')
  await writeFile(apiKeys, '{"openai":"sk-secret-portable"}')

  let writeDone = false
  const pendingWrite = vault.write(join(dir, 'search-config.json'), '{"key":"search-secret"}').then(() => { writeDone = true })
  await new Promise((done) => setTimeout(done, 50))
  ok(!writeDone && !(await exists(join(dir, 'search-config.json'))), '没解锁前写入在等，不会先写出明文文件')

  ok(!(await lock.exists()), '第一次启动没有锁文件，要先设密码')
  ok(await errorOf(() => lock.setup('short')) !== null, `密码少于 ${v.MIN_PASSWORD_LENGTH} 位拒绝`)
  await lock.setup('correct horse')
  await pendingWrite
  const search = await readFile(join(dir, 'search-config.json'), 'utf8')
  const lockText = await readFile(join(dir, 'credential-lock.json'), 'utf8')
  const keyId = JSON.parse(lockText).keyId
  ok(search.startsWith(`inkstone-sealed:v1:${keyId}:`) && !search.includes('search-secret'), '等着的写入用密码锁加密，带锁的 keyId', search.slice(0, 40))
  ok(!lockText.includes('correct horse') && JSON.parse(lockText).unlockers[0].envelope.kdf === 'scrypt', '锁文件里没有密码原文，数据密钥用 scrypt 派生的密钥包着')

  await vault.sweep(v.credentialFilesIn(dir), { countStart: false })
  const sealedKeys = await readFile(apiKeys, 'utf8')
  ok(sealedKeys.startsWith(`inkstone-sealed:v1:${keyId}:`) && !sealedKeys.includes('sk-secret'), '启动迁移把原来的明文凭据加密')
  ok(!(await readdir(dir)).some((name) => name.includes('.plaintext-')), '便携版迁移不留明文备份')
  ok(lines.some((line) => line.startsWith('sealed ')), '迁移写日志')

  const again = new v.CredentialLock(dir)
  const vault2 = v.createCredentialVault({ cipher: again.cipher(), plaintext: () => false, log: () => undefined, plaintextBackups: false })
  ok((await again.unlock('wrong password')).ok === false && (await again.unlock('wrong password')).reason === 'wrong-password' && !again.isUnlocked(), '密码不对解不开')
  ok((await again.unlock('correct horse')).ok && (await vault2.read(apiKeys)) === '{"openai":"sk-secret-portable"}', '下次启动输对密码就能读（模拟换电脑：只靠锁文件和密码）')

  const damaged = new v.CredentialLock(join(root, 'portable-damaged'))
  await mkdir(join(root, 'portable-damaged'), { recursive: true })
  await writeFile(damaged.file, '{"format":"inkstone-credential-lock"')
  ok((await damaged.unlock('correct horse')).reason === 'damaged', '锁文件坏了能分辨出来')

  const damagedDir = join(root, 'portable-damaged')
  const broken = join(damagedDir, 'api-keys.json')
  const plain = join(damagedDir, 'search-config.json')
  await writeFile(broken, 'inkstone-sealed:v1:truncated')
  await writeFile(plain, '{}')
  const retained = await v.setAsideLockedCredentials(damaged, damagedDir)
  ok(retained.length === 1 && await readFile(retained[0], 'utf8') === 'inkstone-sealed:v1:truncated' &&
    !(await damaged.exists()) && (await readdir(damagedDir)).some(name => name.includes('.forgotten-')) &&
    await readFile(plain, 'utf8') === '{}', '忘记密码可旁置可读但损坏的锁及密文，不移动明文')

  const otherFile = join(dir, 'oauth-accounts.json')
  await writeFile(otherFile, `inkstone-sealed:v1:pw-000000000000:${createHash('sha256').update('AAAA').digest('hex').slice(0, 16)}:AAAA\n`)
  {
    const testDir = join(root, 'portable-read-failure')
    await mkdir(testDir, { recursive: true })
    const testLock = new v.CredentialLock(testDir)
    await testLock.setup('fixture password')
    const testVault = v.createCredentialVault({ cipher: testLock.cipher(), plaintext: () => false, log: () => undefined, plaintextBackups: false })
    const target = join(testDir, 'api-keys.json')
    await testVault.write(target, '{}')
    const { default: io } = await import('node:fs/promises')
    const { syncBuiltinESMExports } = await import('node:module')
    const original = io.readFile
    let injected = false
    io.readFile = async (file, ...args) => {
      if (!injected && file === target) {
        injected = true
        throw Object.assign(new Error('synthetic EBUSY'), { code: 'EBUSY' })
      }
      return original(file, ...args)
    }
    syncBuiltinESMExports()
    try {
      await v.setAsideLockedCredentials(testLock, testDir).catch(() => undefined)
    } finally {
      io.readFile = original
      syncBuiltinESMExports()
    }
    ok(injected && await exists(target) && await testLock.exists(), '有密文未能移开时不能单独移走原锁并进入重设流程')
    const move = io.rename
    io.rename = async (file, ...args) => {
      if (file === testLock.file) throw Object.assign(new Error('synthetic EPERM'), { code: 'EPERM' })
      return move(file, ...args)
    }
    syncBuiltinESMExports()
    try {
      ok(!!await errorOf(() => v.setAsideLockedCredentials(testLock, testDir)) && await exists(target) && await testLock.exists(), '移锁失败回滚已移开的密文')
    } finally {
      io.rename = move
      syncBuiltinESMExports()
    }
  }

  const damagedCipher = join(dir, 'image-config.json')
  await writeFile(damagedCipher, `inkstone-sealed:v1:${keyId}:truncated`)
  const moved = await v.setAsideLockedCredentials(again, dir)
  const names = await readdir(dir)
  ok(moved.length === 3 && !(await exists(damagedCipher)) && !(await exists(apiKeys)) && !(await exists(join(dir, 'search-config.json'))) && names.some((name) => name.startsWith('api-keys.json.locked-')), '忘记密码：用这把锁加密的凭据改名移到一边，不删除', moved.join(','))
  ok(await exists(otherFile), '别的密钥加密的文件不动')
  ok(!(await again.exists()) && names.some((name) => name.startsWith('credential-lock.json.forgotten-')) && !again.isUnlocked(), '锁文件改名留着，回到未解锁状态等重设')
  await again.setup('new password 2')
  await vault2.write(apiKeys, '{"openai":"sk-new"}')
  const newKeyId = JSON.parse(await readFile(join(dir, 'credential-lock.json'), 'utf8')).keyId
  ok(newKeyId !== keyId && (await readFile(apiKeys, 'utf8')).startsWith(`inkstone-sealed:v1:${newKeyId}:`) && (await vault2.read(apiKeys)) === '{"openai":"sk-new"}', '重设密码后新填的凭据用新锁加密')
  const oldKeyFile = names.find((name) => name.startsWith('api-keys.json.locked-'))
  const oldLock = names.find((name) => name.startsWith('credential-lock.json.forgotten-'))
  const recovered = new v.CredentialLock(join(root, 'portable-recover'))
  await mkdir(join(root, 'portable-recover'), { recursive: true })
  await writeFile(recovered.file, await readFile(join(dir, oldLock), 'utf8'))
  await writeFile(join(root, 'portable-recover', 'api-keys.json'), await readFile(join(dir, oldKeyFile), 'utf8'))
  const vault3 = v.createCredentialVault({ cipher: recovered.cipher(), plaintext: () => false, log: () => undefined, plaintextBackups: false })
  ok((await recovered.unlock('correct horse')).ok && (await vault3.read(join(root, 'portable-recover', 'api-keys.json'))) === '{"openai":"sk-secret-portable"}', '想起旧密码时，把移开的文件和锁文件换回来还能解开')
}

// 首启选「先不设密码」：凭据按明文存，之后能补设；有锁文件时跳过记号不起作用
async function portableSkipTests(ok, compile, root) {
  const dir = join(root, 'portable-skip')
  await mkdir(dir, { recursive: true })
  const v = await compile(null, {
    stdin: { contents: "export * from './src/main/credential-vault'; export { CredentialLock, CREDENTIAL_LOCK_SKIPPED_FILE } from './src/main/portable-credential-lock'", resolveDir: process.cwd(), loader: 'ts' },
    plugins: [electronStub]
  })
  const lock = new v.CredentialLock(dir)
  const vault = v.createCredentialVault({ cipher: lock.cipher(), plaintext: () => v.portableCredentialsPlaintext(lock), log: () => undefined, plaintextBackups: false })
  const apiKeys = join(dir, 'api-keys.json')
  ok(!(await lock.restoreSkip()) && !lock.isSkipped() && (await v.portablePasswordState(lock)) !== 'set', '第一次启动：没有跳过记号，仍弹设密码窗口')

  let writeDone = false
  const pendingWrite = vault.write(join(dir, 'search-config.json'), '{"key":"search-secret"}').then(() => { writeDone = true })
  await new Promise((done) => setTimeout(done, 50))
  ok(!writeDone, '选择之前写入照样在等')
  await lock.skip()
  await pendingWrite
  ok(lock.isSkipped() && (await v.portablePasswordState(lock)) === 'skipped' && (await exists(join(dir, v.CREDENTIAL_LOCK_SKIPPED_FILE))) && !(await lock.exists()), '先不设密码：留下跳过记号，不生成锁文件')
  ok((await readFile(join(dir, 'search-config.json'), 'utf8')) === '{"key":"search-secret"}', '跳过后等着的写入按明文写出，不会卡住')
  await vault.write(apiKeys, '{"openai":"sk-plain"}')
  ok((await readFile(apiKeys, 'utf8')) === '{"openai":"sk-plain"}' && (await vault.read(apiKeys)) === '{"openai":"sk-plain"}', '跳过后凭据明文读写')
  ok((await lock.cipher().available()) === false, '跳过时加密报不可用而不是一直等')

  const restarted = new v.CredentialLock(dir)
  ok((await restarted.restoreSkip()) && restarted.isSkipped(), '下次启动认出跳过记号，不再弹窗')

  await restarted.setup('correct horse')
  ok((await v.portablePasswordState(restarted)) === 'pending', '密码已提交不等于明文凭据已完成迁移')
  for (const [label, cipher, write] of [
    ['不可加密', { available: async () => false }],
    ['缺少密钥', { keyId: async () => undefined }],
    ['加密抛错', { encrypt: async () => { throw new Error('failed encryption') } }],
    ['校验不符', { decrypt: async () => ({ text: 'different' }) }],
    ['校验抛错', { decrypt: async () => { throw new Error('failed verification') } }],
    ['写入失败', {}, async () => { throw new Error('failed write') }],
    ['写入无效', {}, async () => undefined]
  ]) {
    let attempts = 0
    const failing = v.createCredentialVault({
      cipher: { ...restarted.cipher(), ...cipher }, plaintext: () => false, log: () => undefined, plaintextBackups: false,
      io: { atomicWrite: async (file, text) => { attempts++; await write?.(file, text) } }
    })
    const error = await errorOf(() => failing.sweep([apiKeys], { countStart: false }))
    ok(error instanceof v.CredentialVaultError && error.message.includes('api-keys.json') && !error.message.includes('sk-plain'), `${label}：迁移返回失败文件名，不暴露内容`)
    ok(attempts === (write ? 1 : 0) && (await readFile(apiKeys, 'utf8')) === '{"openai":"sk-plain"}' && (await v.portablePasswordState(restarted)) === 'pending', `${label}：不回退写明文，原文件仍在且可重试`)
  }
  const vault2 = v.createCredentialVault({ cipher: restarted.cipher(), plaintext: () => v.portableCredentialsPlaintext(restarted), log: () => undefined, plaintextBackups: false })
  await vault2.sweep(v.credentialFilesIn(dir), { countStart: false })
  const keyId = await restarted.keyIdOnDisk()
  const sealed = await readFile(apiKeys, 'utf8')
  ok(!restarted.isSkipped() && (await v.portablePasswordState(restarted)) === 'set' && !(await exists(join(dir, v.CREDENTIAL_LOCK_SKIPPED_FILE))), '在设置里补设密码：跳过记号删掉，状态变成已设')
  ok(sealed.startsWith(`inkstone-sealed:v1:${keyId}:`) && !sealed.includes('sk-plain') && !(await readdir(dir)).some((name) => name.includes('.plaintext-')), '补设后明文凭据立即加密，不留明文备份')

  await writeFile(join(dir, v.CREDENTIAL_LOCK_SKIPPED_FILE), '{}')
  const guarded = new v.CredentialLock(dir)
  ok(!(await guarded.restoreSkip()) && !guarded.isSkipped(), '已设密码时即使放回跳过记号也照样要密码')
  ok(await errorOf(() => guarded.skip()) !== null, '有锁文件时不能再选跳过')
  ok((await guarded.unlock('correct horse')).ok, '已设密码的照常解锁')
}

async function portablePasswordIpcTests(ok, compile, root) {
  const dir = join(root, 'portable-ipc')
  const handlers = new Map()
  let win
  let windows = 0
  let answer = { action: 'quit' }
  class PasswordWindow extends EventEmitter {
    static getFocusedWindow() { return null }
    constructor() { super(); win = this; windows++ }
    webContents = { on() {}, setWindowOpenHandler() {}, executeJavaScript: async () => answer }
    async loadURL() { this.emit('page-title-updated', { preventDefault() {} }, 'inkstone-answer-1') }
    isDestroyed() { return !!this.destroyed }
    destroy() { this.destroyed = true; this.emit('closed') }
    hide() {}
  }
  const e = globalThis.__fakeElectron
  e.app.getLocale = () => 'zh-CN'
  e.BrowserWindow = PasswordWindow
  e.nativeTheme = { shouldUseDarkColors: false }
  const v = await compile(null, {
    stdin: { contents: "export * from './src/main/credential-vault'; export { registerAuthIpc } from './src/main/ipc/auth-ipc'; export { CredentialLock } from './src/main/portable-credential-lock'", resolveDir: process.cwd(), loader: 'ts' },
    plugins: [electronStub, testModulePlugin('portable-paths', {
      namespace: 'portable-paths', imports: [[/^\.\/paths$/, 'paths']],
      load: () => ({ contents: `export const YAN_DIR = ${JSON.stringify(dir)}; export const PORTABLE_DATA_DIR = YAN_DIR` })
    }), {
      name: 'unrelated-auth-imports',
      setup(builder) {
        builder.onResolve({ filter: /^\.\.\// }, ({ importer, path }) => {
          if (importer.endsWith('auth-ipc.ts') && !['../credential-vault', '../portable-unlock-window', '../restored-readonly', '../../shared/ui-lang'].includes(path)) return { path, namespace: 'unused-auth' }
        })
        builder.onLoad({ filter: /.*/, namespace: 'unused-auth' }, () => ({ contents: 'module.exports = {}' }))
      }
    }]
  })
  v.registerAuthIpc({ handle: (name, fn) => handlers.set(name, fn) }, {})
  const set = handlers.get('yan:setPortablePassword')
  const state = handlers.get('yan:portablePasswordState')
  const lock = v.portableCredentialLock
  await lock.skip()
  const first = join(dir, 'api-keys.json')
  const last = join(dir, 'search-config.json')
  await writeFile(first, '{invalid')
  await writeFile(last, '{"k":"fixture"}')
  ok(!(await set()).ok && !(await lock.exists()) && (await state()) === 'skipped', '提交前取消不会设锁或启动迁移')
  answer = { action: 'submit', password: 'fixture password', confirm: 'fixture password' }
  const setup = lock.setup.bind(lock)
  let prevented = false
  lock.setup = async (password) => {
    win.emit('close', { preventDefault() { prevented = true } })
    win.destroy()
    ok(!(await set()).ok && windows === 2, '强制销毁窗口后，正在提交的请求仍排斥并发设锁')
    await rm(lock.skipFile)
    await mkdir(lock.skipFile)
    await setup(password)
  }
  const result = await set()
  ok(prevented && !result.ok && result.error?.includes('api-keys.json') && (await state()) === 'pending', '提交时拦截关闭；强制销毁和清理跳过记号失败都不会把迁移结果误报为取消')
  const sealed = await readFile(last, 'utf8')
  ok(sealed.startsWith('inkstone-sealed:v1:') && (await readFile(first, 'utf8')) === '{invalid', '单文件失败不阻断后续文件，坏文件原样保留')
  const restarted = new v.CredentialLock(dir)
  ok((await restarted.unlock(answer.password)).ok && (await v.portablePasswordState(restarted)) === 'pending', '重新解锁后仍能识别未完成的迁移')
  await writeFile(first, '{"k":"repaired"}')
  const savedLock = join(dir, 'saved-fixture-lock')
  await rename(lock.file, savedLock)
  ok(!(await set()).ok && (await state()) === 'pending' && (await readFile(first, 'utf8')) === '{"k":"repaired"}', '锁文件缺失时拒绝迁移，避免仅靠内存中的密钥加密')
  await rename(savedLock, lock.file)
  ok((await set()).ok && windows === 2 && (await state()) === 'set' && (await readFile(last, 'utf8')) === sealed, '设置页重试复用原锁，不弹窗、不重写已成功的文件，全部验证后才显示已加密')
  ok((await v.credentialVault.read(first)) === '{"k":"repaired"}' && (await v.credentialVault.read(last)) === '{"k":"fixture"}', '部分失败后重试，两份文件都能正常读回')
}

async function retentionTests(ok, compile, root) {
  const dir = join(root, 'retention')
  await mkdir(dir, { recursive: true })
  const v = await compile(null, {
    stdin: { contents: "export * from './src/main/credential-vault'", resolveDir: process.cwd(), loader: 'ts' },
    plugins: [electronStub]
  })
  const fake = fakeSafeStorage()
  const lines = []
  let clock = Date.now()
  let plaintext = false
  let currentKey = 'aaaaaaaaaaaaaaaa'
  const vault = v.createCredentialVault({
    cipher: v.safeStorageCipher(async () => fake.safeStorage, async () => currentKey),
    plaintext: () => plaintext,
    log: (file, line) => lines.push(line),
    now: () => clock
  })
  const file = join(dir, 'api-keys.json')
  const stateFile = join(dir, 'credential-vault-state.json')
  const backups = async () => (await readdir(dir)).filter((name) => name.startsWith('api-keys.json.plaintext-'))
  const okStarts = async () => JSON.parse(await readFile(stateFile, 'utf8')).files['api-keys.json'].okStarts
  await writeFile(file, '{"key":"sk-retention-SECRET"}')
  await vault.sweep([file])
  ok((await backups()).length === 1 && (await okStarts()) === 0, '迁移那次启动不算成功解密')
  ok(v.backupCreatedAt(join(dir, (await backups())[0]), 0) > Date.now() - 60_000, '从备份文件名取出创建时间')

  clock = Date.now() + 8 * DAY
  for (let i = 0; i < 4; i++) await vault.sweep([file])
  ok((await okStarts()) === 4 && (await backups()).length === 1, '连续 4 次成功解密不删备份')
  fake.state.failDecrypt = true
  await errorOf(() => vault.read(file))
  fake.state.failDecrypt = false
  ok((await okStarts()) === 0 && lines.some((line) => line.startsWith('stable-reset')), '任何一次解密失败计数清零并记日志')
  for (let i = 0; i < 4; i++) await vault.sweep([file])
  ok((await okStarts()) === 4 && (await backups()).length === 1, '清零后重新从头计数')
  currentKey = undefined
  const noLocalState = await errorOf(() => vault.read(file))
  currentKey = 'aaaaaaaaaaaaaaaa'
  ok(noLocalState instanceof v.CredentialVaultError && noLocalState.message.includes('系统加密') && !noLocalState.message.includes('密钥已变化'), '读不到 Local State 时按「系统加密暂不可用」报错，不说成密钥变化', noLocalState?.message)
  ok((await okStarts()) === 4, '读不到 Local State 不清零计数')
  clock = Date.now() + 6 * DAY
  await vault.sweep([file])
  ok((await okStarts()) === 5 && (await backups()).length === 1, '连续 5 次成功但备份未满 7 天不删')
  clock = Date.now() + 8 * DAY
  await vault.sweep([file])
  ok((await backups()).length === 0, '连续 5 次以上成功且备份满 7 天后自动删除')
  ok(lines.some((line) => line.startsWith('backup-deleted') && line.includes('successful starts')), '自动删除写进日志')
  const stateText = await readFile(stateFile, 'utf8')
  ok(!stateText.includes('sk-retention-SECRET') && Object.keys(JSON.parse(stateText).files['api-keys.json']).sort().join(',') === 'okStarts,updatedAt', '状态文件只有计数和时间，不含密钥')

  plaintext = true
  await vault.sweep([file])
  ok((await okStarts()) === 0, '回退到明文后计数清零')
  plaintext = false
  await vault.sweep([file])
  ok((await backups()).length === 1, '回退后再加密产生新的明文备份')
  clock = Date.now() + 8 * DAY
  for (let i = 0; i < 4; i++) await vault.sweep([file])
  ok((await backups()).length === 1, '新备份同样要等连续 5 次成功')
  await vault.sweep([file])
  ok((await backups()).length === 0, '新备份满足条件后同样自动删除')

  await writeFile(file, '{"key":"sk-manual"}')
  await vault.sweep([file])
  const other = join(dir, 'oauth-accounts.json')
  await writeFile(other, '{"version":1,"providers":{}}')
  await vault.sweep([other])
  const listed = await vault.backups([file, other])
  ok(listed.length === 2, '手动删除前列出全部明文备份')
  const trashed = []
  const result = await vault.removeBackups([file, other], async (path) => {
    trashed.push(path)
    await rm(path)
  })
  ok(result.removed.length === 2 && result.failed.length === 0 && trashed.join() === listed.join(), '手动删除逐个交给删除函数（应用里是直接删除，不进回收站）')
  ok((await vault.backups([file, other])).length === 0 && (await vault.read(file)) === '{"key":"sk-manual"}', '手动删除只删备份，加密文件照常可读')
  ok(lines.filter((line) => line.includes('removed by the user')).length === 2, '手动删除写进日志')
  await writeFile(file, '{"key":"sk-manual"}')
  await vault.sweep([file])
  fake.state.failDecrypt = true
  const kept = await vault.removeBackups([file], async (path) => rm(path))
  fake.state.failDecrypt = false
  ok(kept.skipped.length === 1 && kept.removed.length === 0 && (await vault.backups([file])).length === 1 && lines.some((line) => line.startsWith('backup-kept')), '手动删除跳过此刻解不开的文件对应的备份，并返回跳过份数')
  const failed = await vault.removeBackups([file], async () => { throw new Error('in use') })
  ok(failed.failed.length === 1 && (await vault.backups([file])).length === 1 && lines.some((line) => line.startsWith('backup-delete-failed')), '删除失败的备份保留并记日志')

  const guardOf = async (prepare, restore) => {
    await prepare()
    const result = await vault.removeBackups([file], async (path) => rm(path))
    await restore()
    return result
  }
  const sealedMain = await readFile(file, 'utf8')
  const moved = `${file}.moved`
  const unreadableMain = await guardOf(async () => { await rename(file, moved); await mkdir(file) }, async () => { await rm(file, { recursive: true }); await rename(moved, file) })
  ok(unreadableMain.skipped.length === 1 && unreadableMain.removed.length === 0 && (await vault.backups([file])).length === 1 && lines.some((line) => line.includes('backup-kept') && line.includes('cannot be read')), '主文件读取出错（非缺失）时跳过并记原因，不删备份')
  const missingMain = await guardOf(() => rename(file, moved), () => rename(moved, file))
  ok(missingMain.skipped.length === 1 && missingMain.removed.length === 0 && (await vault.backups([file])).length === 1 && lines.some((line) => line.includes('backup-kept') && line.includes('missing')), '主文件缺失时跳过并记原因，不删唯一一份备份')
  const junkMain = await guardOf(() => writeFile(file, '{not json'), () => writeFile(file, sealedMain))
  ok(junkMain.skipped.length === 1 && junkMain.removed.length === 0 && (await vault.backups([file])).length === 1 && lines.some((line) => line.includes('backup-kept') && line.includes('not valid JSON')), '主文件是解析不了的明文时跳过并记原因，不删备份')

  const holdDir = join(root, 'remove-lock')
  await mkdir(holdDir, { recursive: true })
  const holdFile = join(holdDir, 'api-keys.json')
  let holdRelease = () => undefined
  let holdGate = null
  const holdVault = v.createCredentialVault({
    cipher: v.safeStorageCipher(async () => fake.safeStorage, async () => currentKey),
    plaintext: () => false,
    log: () => undefined,
    io: { atomicWrite: async (target, content) => { if (holdGate) await holdGate; await writeFile(target, content) } }
  })
  await writeFile(holdFile, '{"key":"sk-hold"}')
  await holdVault.sweep([holdFile])
  holdGate = new Promise((done) => { holdRelease = done })
  const holdWrite = holdVault.write(holdFile, '{"key":"sk-hold-2"}')
  let holdRemoved = false
  const holdRemoval = holdVault.removeBackups([holdFile], async (path) => { holdRemoved = true; await rm(path) })
  await new Promise((done) => setTimeout(done, 60))
  ok(!holdRemoved && (await holdVault.backups([holdFile])).length === 1, '删除备份与写入共用文件锁：写入未完成时不动备份')
  holdRelease()
  await holdWrite
  const holdResult = await holdRemoval
  ok(holdRemoved && holdResult.removed.length === 1 && (await holdVault.read(holdFile)) === '{"key":"sk-hold-2"}', '写入完成后才删除备份，且新内容可读')
  await writeFile(file, sealedMain)

  const pdir = join(root, 'progress')
  await mkdir(pdir, { recursive: true })
  const pfile = join(pdir, 'api-keys.json')
  const pstate = async () => JSON.parse(await readFile(join(pdir, 'credential-vault-state.json'), 'utf8')).files['api-keys.json'].okStarts
  const pbackups = async () => (await readdir(pdir)).filter((name) => name.startsWith('api-keys.json.plaintext-'))
  await writeFile(pfile, '{"key":"sk-progress"}')
  await vault.sweep([pfile])
  clock = Date.now()
  let progress = await vault.backupProgress([pfile])
  ok(progress.count === 1 && progress.startsLeft === 5 && progress.daysLeft === 7, '进度：刚迁移时还差 5 次成功启动、7 天', JSON.stringify(progress))
  ok(JSON.stringify(await vault.backupProgress([join(pdir, 'search-config.json')])) === JSON.stringify({ count: 0, startsLeft: 0, daysLeft: 0 }), '进度：没有明文备份的文件不计入')
  clock = Date.now() + 3 * DAY
  await vault.sweep([pfile])
  await vault.sweep([pfile])
  progress = await vault.backupProgress([pfile])
  ok(progress.startsLeft === 3 && progress.daysLeft === 4, '进度：2 次成功启动、过去 3 天后还差 3 次、4 天', JSON.stringify(progress))
  for (let i = 0; i < 3; i++) await vault.sweep([pfile], { countStart: false })
  ok((await pstate()) === 2 && (await pbackups()).length === 1, '每日检查（countStart: false）不增加启动次数')
  clock = Date.now() + 8 * DAY
  await vault.sweep([pfile], { countStart: false })
  progress = await vault.backupProgress([pfile])
  ok((await pbackups()).length === 1 && progress.startsLeft === 3 && progress.daysLeft === 0, '每日检查不会因为时间到了就提前删除：启动次数不够仍保留', JSON.stringify(progress))
  for (let i = 0; i < 3; i++) await vault.sweep([pfile])
  ok((await pstate()) === 5 && (await pbackups()).length === 0, '启动次数补够且满 7 天后照旧在启动时自动删除')
  ok(JSON.stringify(await vault.backupProgress([pfile])) === JSON.stringify({ count: 0, startsLeft: 0, daysLeft: 0 }), '全部删除后进度归零')

  const qdir = join(root, 'progress-daily')
  await mkdir(qdir, { recursive: true })
  const qfile = join(qdir, 'api-keys.json')
  await writeFile(qfile, '{"key":"sk-daily"}')
  clock = Date.now()
  await vault.sweep([qfile])
  clock = Date.now() + DAY
  for (let i = 0; i < 5; i++) await vault.sweep([qfile])
  progress = await vault.backupProgress([qfile])
  ok(progress.count === 1 && progress.startsLeft === 0 && progress.daysLeft === 6, '启动次数够了、还差 6 天时只显示天数', JSON.stringify(progress))
  clock = Date.now() + 8 * DAY
  await vault.sweep([qfile], { countStart: false })
  ok((await vault.backups([qfile])).length === 0 && JSON.parse(await readFile(join(qdir, 'credential-vault-state.json'), 'utf8')).files['api-keys.json'].okStarts === 5, '常驻不重启：启动次数够了、满 7 天后，每日检查就会删掉备份，且不改计数')

  let ticks = 0
  const seen = []
  const stop = v.startDailyCredentialSweep((error) => seen.push(error.message), async () => {
    ticks++
    if (ticks === 2) throw new Error('boom')
  }, 15)
  await new Promise((done) => setTimeout(done, 120))
  stop()
  const after = ticks
  await new Promise((done) => setTimeout(done, 60))
  ok(after >= 3 && ticks === after && seen.join() === 'boom', '定时器按间隔重复执行；出错交给回调且不中断；停止后不再执行', `${after}/${ticks}/${seen.join()}`)
}

await runSuite(import.meta.url, async (ok, compile) => {
  const root = await mkdtemp(join(tmpdir(), 'inkstone-credential-vault-'))
  await storeTests(ok, compile, root)
  await vaultTests(ok, compile, root)
  await retentionTests(ok, compile, root)
  await portableLockTests(ok, compile, root)
  await portableSkipTests(ok, compile, root)
  await portablePasswordIpcTests(ok, compile, root)
})
