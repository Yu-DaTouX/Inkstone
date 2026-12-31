import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { atomicWriteFile } from './atomic-write'
import { isPassphraseEnvelope, openWithPassphrase, sealWithPassphrase, type PassphraseEnvelope } from './backup-credentials'
import type { CredentialCipher } from './credential-vault'

// 便携版凭据锁：随机生成一把数据密钥加密凭据文件，数据密钥再用用户的密码（scrypt + AES-256-GCM）包起来，
// 和数据目录一起放在 U 盘上。拿到 U 盘没有密码解不开；换电脑只要输对密码。
// 忘记密码无法找回：只能把加密的凭据移到一边，重设密码后重新填写。
// unlockers 是数组，以后加硬件密钥只需再包一份同一把数据密钥。
export const CREDENTIAL_LOCK_FILE = 'credential-lock.json'
// 首启选了「先不设密码」留下的记号：只在没有锁文件时生效，凭据按明文存；有锁文件时一律要密码
export const CREDENTIAL_LOCK_SKIPPED_FILE = 'credential-lock-skipped.json'
export const MIN_PASSWORD_LENGTH = 8
const LOCK_FORMAT = 'inkstone-credential-lock'
const SKIP_FORMAT = 'inkstone-credential-lock-skipped'
const KEY_FORMAT = 'inkstone-credential-key'
const DATA_KEY_BYTES = 32
const IV_BYTES = 12
const TAG_BYTES = 16

interface PasswordUnlocker {
  kind: 'password'
  envelope: PassphraseEnvelope
}

interface LockFile {
  format: typeof LOCK_FORMAT
  version: 1
  keyId: string
  createdAt: string
  unlockers: PasswordUnlocker[]
}

export type UnlockResult = { ok: true } | { ok: false; reason: 'wrong-password' | 'missing' | 'damaged' }
type OpenKey = { key: Buffer; keyId: string }

function parseLock(text: string): LockFile | null {
  try {
    const value = JSON.parse(text) as Partial<LockFile> | null
    if (!value || value.format !== LOCK_FORMAT || value.version !== 1 || typeof value.keyId !== 'string' || !/^pw-[0-9a-f]{12}$/.test(value.keyId) || !Array.isArray(value.unlockers)) return null
    const unlockers = value.unlockers.filter((item): item is PasswordUnlocker => item?.kind === 'password' && isPassphraseEnvelope(item.envelope, KEY_FORMAT))
    return unlockers.length ? { format: LOCK_FORMAT, version: 1, keyId: value.keyId, createdAt: String(value.createdAt ?? ''), unlockers } : null
  } catch {
    return null
  }
}

function stamp(): string {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
}

export class CredentialLock {
  readonly file: string
  readonly skipFile: string
  private unlocked: OpenKey | null = null
  private skippedNow = false
  private waiters: Array<(value: OpenKey | null) => void> = []

  constructor(dir: string) {
    this.file = join(dir, CREDENTIAL_LOCK_FILE)
    this.skipFile = join(dir, CREDENTIAL_LOCK_SKIPPED_FILE)
  }

  async exists(): Promise<boolean> {
    return (await this.readText()) !== null
  }

  isUnlocked(): boolean {
    return this.unlocked !== null
  }

  // 没设密码、凭据按明文存（首启选了「先不设密码」）
  isSkipped(): boolean {
    return this.skippedNow
  }

  // 启动时调用：有锁文件就不算跳过（照常要密码），只有没锁文件且留有跳过记号才按明文继续
  async restoreSkip(): Promise<boolean> {
    if (this.unlocked || (await this.readText()) !== null) return false
    try {
      await readFile(this.skipFile, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
    this.markSkipped()
    return true
  }

  async skip(): Promise<void> {
    if ((await this.readText()) !== null) throw new Error('credential lock already exists')
    await mkdir(dirname(this.skipFile), { recursive: true })
    await atomicWriteFile(this.skipFile, `${JSON.stringify({ format: SKIP_FORMAT, version: 1, skippedAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600, durable: true })
    this.markSkipped()
  }

  private markSkipped(): void {
    this.skippedNow = true
    const waiting = this.waiters
    this.waiters = []
    for (const resolve of waiting) resolve(null)
  }

  private async readText(): Promise<string | null> {
    try {
      return await readFile(this.file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  private open(key: Buffer, keyId: string): void {
    this.unlocked = { key, keyId }
    this.skippedNow = false
    const waiting = this.waiters
    this.waiters = []
    for (const resolve of waiting) resolve(this.unlocked)
  }

  // 没解锁前所有读写都在这里等，绝不退回明文写入；选了不设密码时返回 null（加密不可用，凭据库按明文模式走）
  private ready(): Promise<OpenKey | null> {
    if (this.unlocked) return Promise.resolve(this.unlocked)
    if (this.skippedNow) return Promise.resolve(null)
    return new Promise((resolve) => this.waiters.push(resolve))
  }

  private async key(): Promise<OpenKey> {
    const opened = await this.ready()
    if (!opened) throw new Error('portable password not set')
    return opened
  }

  async setup(password: string): Promise<void> {
    if (password.length < MIN_PASSWORD_LENGTH) throw new Error(`password shorter than ${MIN_PASSWORD_LENGTH}`)
    if ((await this.readText()) !== null) throw new Error('credential lock already exists')
    const key = randomBytes(DATA_KEY_BYTES)
    const keyId = `pw-${randomBytes(6).toString('hex')}`
    const lock: LockFile = {
      format: LOCK_FORMAT,
      version: 1,
      keyId,
      createdAt: new Date().toISOString(),
      unlockers: [{ kind: 'password', envelope: await sealWithPassphrase(KEY_FORMAT, key, password) }]
    }
    await mkdir(dirname(this.file), { recursive: true })
    await atomicWriteFile(this.file, `${JSON.stringify(lock, null, 2)}\n`, { mode: 0o600, durable: true })
    this.open(key, keyId)
    // 锁文件已提交，残留的跳过记号不会生效。清理失败不能让调用方误以为设锁失败而跳过迁移。
    await rm(this.skipFile, { force: true }).catch(() => undefined)
  }

  async unlock(password: string): Promise<UnlockResult> {
    const text = await this.readText()
    if (text === null) return { ok: false, reason: 'missing' }
    const lock = parseLock(text)
    if (!lock) return { ok: false, reason: 'damaged' }
    for (const unlocker of lock.unlockers) {
      try {
        const key = await openWithPassphrase(unlocker.envelope, password)
        if (key.length !== DATA_KEY_BYTES) return { ok: false, reason: 'damaged' }
        this.open(key, lock.keyId)
        return { ok: true }
      } catch {
      }
    }
    return { ok: false, reason: 'wrong-password' }
  }

  // null 是没有锁，undefined 是读得到但锁已坏；I/O 异常交给调用方重试。
  async keyIdOnDisk(): Promise<string | null | undefined> {
    const text = await this.readText()
    return text === null ? null : parseLock(text)?.keyId
  }

  async confirmedKeyId(): Promise<string | null> {
    const keyId = this.unlocked?.keyId
    return keyId && keyId === (await this.keyIdOnDisk()) ? keyId : null
  }

  // 忘记密码：锁文件改名留着（以后想起密码还能手动换回来），解锁状态清掉，等重新设密码
  async setAside(): Promise<string | null> {
    this.unlocked = null
    if ((await this.readText()) === null) return null
    const target = `${this.file}.forgotten-${stamp()}.bak`
    await rename(this.file, target)
    return target
  }

  cipher(): CredentialCipher {
    return {
      available: async () => (await this.ready()) !== null,
      encrypt: async (text) => {
        const { key } = await this.key()
        const iv = randomBytes(IV_BYTES)
        const cipher = createCipheriv('aes-256-gcm', key, iv)
        const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
        return Buffer.concat([iv, cipher.getAuthTag(), body])
      },
      decrypt: async (data) => {
        const { key } = await this.key()
        if (data.length < IV_BYTES + TAG_BYTES) throw new Error('ciphertext too short')
        const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, IV_BYTES))
        decipher.setAuthTag(data.subarray(IV_BYTES, IV_BYTES + TAG_BYTES))
        const text = Buffer.concat([decipher.update(data.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8')
        return { text, stale: false }
      },
      keyId: async () => (await this.ready())?.keyId
    }
  }
}
