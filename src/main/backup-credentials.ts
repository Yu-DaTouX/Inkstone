import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { readOptionalText } from './persisted-document'
import { pick } from '../shared/ui-lang'

export const CREDENTIAL_BUNDLE_FILE = 'credentials.enc.json'

const VAULT_CREDENTIAL_NAMES = [
  'api-keys.json',
  'codex-accounts.json',
  'image-config.json',
  'oauth-accounts.json',
  'relay-bridge.json',
  'remote-computers.json',
  'search-config.json'
] as const

export interface CredentialBundlePayload {
  version: 1
  exportedAt: string
  authJson?: string
  vaultFiles: Record<string, string>
}

// 口令加密信封：scrypt 派生密钥 + AES-256-GCM。凭据导出和便携版凭据锁共用
export interface PassphraseEnvelope<F extends string = string> {
  format: F
  version: 1
  kdf: 'scrypt'
  n: number
  r: number
  p: number
  salt: string
  iv: string
  tag: string
  ciphertext: string
}

type EncryptedEnvelope = PassphraseEnvelope<'inkstone-credentials'>

const SCRYPT_N = 32768
const SCRYPT_R = 8
const SCRYPT_P = 1
const KEY_LEN = 32

function deriveKey(passphrase: string, salt: Buffer, n = SCRYPT_N, r = SCRYPT_R, p = SCRYPT_P): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(passphrase, salt, KEY_LEN, { N: n, r, p, maxmem: 128 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error)
      else resolve(key)
    })
  })
}

export async function sealWithPassphrase<F extends string>(format: F, plaintext: Buffer, passphrase: string): Promise<PassphraseEnvelope<F>> {
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const key = await deriveKey(passphrase, salt)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()])
  return {
    format,
    version: 1,
    kdf: 'scrypt',
    n: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: encrypted.toString('base64')
  }
}

export function isPassphraseEnvelope(value: unknown, format: string): value is PassphraseEnvelope {
  const envelope = value as Partial<PassphraseEnvelope> | null
  return !!envelope && typeof envelope === 'object' &&
    envelope.format === format &&
    envelope.version === 1 &&
    envelope.kdf === 'scrypt' &&
    typeof envelope.salt === 'string' &&
    typeof envelope.iv === 'string' &&
    typeof envelope.tag === 'string' &&
    typeof envelope.ciphertext === 'string'
}

// 口令不对或密文被改都会抛错（GCM 校验失败）
export async function openWithPassphrase(envelope: PassphraseEnvelope, passphrase: string): Promise<Buffer> {
  const n = typeof envelope.n === 'number' && envelope.n >= 16384 && envelope.n <= 262144 ? envelope.n : SCRYPT_N
  const r = typeof envelope.r === 'number' && envelope.r >= 1 && envelope.r <= 32 ? envelope.r : SCRYPT_R
  const p = typeof envelope.p === 'number' && envelope.p >= 1 && envelope.p <= 8 ? envelope.p : SCRYPT_P
  const key = await deriveKey(passphrase, Buffer.from(envelope.salt, 'base64'), n, r, p)
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'))
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'))
  return Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, 'base64')), decipher.final()])
}

export async function encryptCredentialBundle(payload: CredentialBundlePayload, passphrase: string): Promise<string> {
  if (!passphrase || passphrase.length < 4) {
    throw new Error(pick('加密凭据的口令至少需要 4 个字符', 'Credential encryption passphrase must be at least 4 characters'))
  }
  const envelope: EncryptedEnvelope = await sealWithPassphrase('inkstone-credentials', Buffer.from(JSON.stringify(payload), 'utf8'), passphrase)
  return `${JSON.stringify(envelope, null, 2)}\n`
}

export async function decryptCredentialBundle(text: string, passphrase: string): Promise<CredentialBundlePayload> {
  if (!passphrase) {
    throw new Error(pick('需要输入口令才能解密备份中的登录凭据', 'A passphrase is required to decrypt credentials in this backup'))
  }
  let envelope: unknown
  try {
    envelope = JSON.parse(text)
  } catch {
    throw new Error(pick('凭据备份文件格式无效', 'Invalid encrypted credentials file'))
  }
  if (!isPassphraseEnvelope(envelope, 'inkstone-credentials')) {
    throw new Error(pick('凭据备份文件格式不受支持', 'Unsupported encrypted credentials format'))
  }
  try {
    const decrypted = await openWithPassphrase(envelope, passphrase)
    const payload = JSON.parse(decrypted.toString('utf8')) as Partial<CredentialBundlePayload>
    if (payload.version !== 1 || !payload.vaultFiles || typeof payload.vaultFiles !== 'object' || Array.isArray(payload.vaultFiles)) {
      throw new Error('Invalid payload')
    }
    const vaultFiles: Record<string, string> = {}
    for (const [name, content] of Object.entries(payload.vaultFiles)) {
      if (typeof content === 'string') vaultFiles[basename(name)] = content
    }
    return {
      version: 1,
      exportedAt: typeof payload.exportedAt === 'string' ? payload.exportedAt : new Date().toISOString(),
      ...(typeof payload.authJson === 'string' ? { authJson: payload.authJson } : {}),
      vaultFiles
    }
  } catch {
    throw new Error(pick('口令不正确或加密凭据文件已损坏', 'Incorrect passphrase or damaged encrypted credentials file'))
  }
}

function checkCredentialJson(content: string): void {
  try {
    const value: unknown = JSON.parse(content.replace(/^\uFEFF/, ''))
    if (!value || typeof value !== 'object') throw new TypeError()
  } catch {
    throw new Error(pick('凭据备份文件格式无效', 'Invalid encrypted credentials file'))
  }
}

// 设备表只存令牌哈希，仍由 RemoteDeviceStore 读写。只随口令包迁移匹配的隧道身份，不沿用旧机 SSH / 桌面授权。
function pairedDevices(bridge: string, source: string): string {
  const clients = JSON.parse(bridge).clients
  const table = JSON.parse(source)
  if (!Array.isArray(clients) || table.version !== 1 || !Array.isArray(table.devices)) {
    throw new Error(pick('远程配对数据格式无效，请检查设备列表后重试', 'Invalid remote pairing data. Check paired devices and retry.'))
  }
  const active = new Set(clients.filter(c => c?.revokedAt === null && c.kind === 'phone').map(c => c.id))
  const devices = table.devices.flatMap((d: Record<string, unknown>) => {
    if (typeof d?.tunnelClientId !== 'string' || !active.has(d.tunnelClientId) || d.revokedAt !== null ||
        typeof d.tokenHash !== 'string' || !/^[a-f0-9]{64}$/.test(d.tokenHash)) return []
    const { id, name, createdAt, lastSeenAt, tokenHash, tunnelClientId, revokedAt, agent } = d
    return [{ id, name, kind: 'phone', createdAt, lastSeenAt, tokenHash, tunnelClientId, revokedAt, agent }]
  })
  return JSON.stringify({ version: 1, devices })
}

export async function exportCurrentCredentials(
  piAgentDir: string,
  yanDir: string,
  readVault: (file: string) => Promise<string | null> = readOptionalText
): Promise<CredentialBundlePayload> {
  const vaultFiles: Record<string, string> = {}
  for (const name of VAULT_CREDENTIAL_NAMES) {
    const file = join(yanDir, name)
    const content = await readVault(file)
    if (content === null) continue
    checkCredentialJson(content)
    vaultFiles[name] = content
  }
  if (vaultFiles['relay-bridge.json']) {
    const devices = await readOptionalText(join(yanDir, 'remote-devices.json'))
    if (devices) vaultFiles['remote-devices.json'] = pairedDevices(vaultFiles['relay-bridge.json'], devices)
  }
  const authJson = await readOptionalText(join(piAgentDir, 'auth.json'))
  if (authJson !== null) checkCredentialJson(authJson)
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    ...(authJson !== null ? { authJson } : {}),
    vaultFiles
  }
}

export async function importCredentialBundle(
  payload: CredentialBundlePayload,
  targetPiAgentDir: string,
  targetYanDir: string,
  writeVault: (file: string, content: string) => Promise<void> = (file, content) => writeFile(file, content, { encoding: 'utf8', mode: 0o600 })
): Promise<{ importedCount: number }> {
  let importedCount = 0
  await mkdir(targetPiAgentDir, { recursive: true, mode: 0o700 })
  await mkdir(targetYanDir, { recursive: true, mode: 0o700 })
  if (typeof payload.authJson === 'string' && payload.authJson.trim()) {
    await writeFile(join(targetPiAgentDir, 'auth.json'), payload.authJson, { encoding: 'utf8', mode: 0o600 })
    importedCount++
  }
  const allowedNames = new Set<string>(VAULT_CREDENTIAL_NAMES)
  for (const [name, content] of Object.entries(payload.vaultFiles)) {
    if (!allowedNames.has(name) || typeof content !== 'string') continue
    await writeVault(join(targetYanDir, name), content)
    importedCount++
  }
  const bridge = payload.vaultFiles['relay-bridge.json']
  const devices = payload.vaultFiles['remote-devices.json']
  if (bridge && devices) {
    await writeFile(join(targetYanDir, 'remote-devices.json'), pairedDevices(bridge, devices), { encoding: 'utf8', mode: 0o600 })
    importedCount++
  }
  return { importedCount }
}
