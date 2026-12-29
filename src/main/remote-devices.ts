import { RemoteSendReceipts } from './remote-send-receipts'
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile, copyFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  REMOTE_PAIRING_CODE_RE,
  REMOTE_PAIRING_TTL_MS,
  type RemoteDeviceRecord,
  type RemoteDeviceSummary
} from '../shared/remote-protocol'
import { parseSshEd25519PublicKey } from '../shared/remote-ssh'
import { pick } from '../shared/ui-lang'

interface StoredDevice extends RemoteDeviceRecord {
  tokenHash: string
}

interface DeviceFile {
  version: 1
  devices: StoredDevice[]
}

const MAX_DEVICES = 20
const MAX_PAIR_ATTEMPTS = 5
const DEVICE_NAME_MAX = 60
const LAST_SEEN_WRITE_INTERVAL_MS = 60_000

function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

function sameHash(left: string, right: string): boolean {
  const a = Buffer.from(left, 'hex')
  const b = Buffer.from(right, 'hex')
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b)
}

function stripBrandPrefix(name: string): string {
  return name.replace(/^(?:砚|Inkstone)\s*·\s*/, '')
}

function cleanName(value: unknown): string {
  const text = typeof value === 'string' ? stripBrandPrefix(value.replace(/[\u0000-\u001f\u007f]/g, '').trim()) : ''
  return (text || pick('未命名设备', 'Unnamed device')).slice(0, DEVICE_NAME_MAX)
}

export type PairResult =
  | { ok: true; device: RemoteDeviceSummary; token: string }
  | { ok: false; error: 'no_pairing' | 'expired' | 'invalid_code' | 'too_many_attempts' | 'device_limit' }

export type ViewerPairResult =
  | { ok: true; device: RemoteDeviceSummary; token: string }
  | { ok: false; error: 'invalid_code' | 'device_limit' }

export class RemoteDeviceStore {
  readonly receipts: RemoteSendReceipts
  private readonly file: string
  private devices: StoredDevice[] | null = null
  private loading: Promise<StoredDevice[]> | null = null
  private pairing: { code: string; expiresAt: number; attempts: number } | null = null
  private lastSeenWrittenAt = new Map<string, number>()
  private writing: Promise<void> = Promise.resolve()
  private queue: Promise<unknown> = Promise.resolve()
  private readonly shares = new Map<string, string>()
  private viewerDevices: StoredDevice[] = []

  constructor(dir: string, private readonly now: () => number = Date.now) {
    this.file = join(dir, 'remote-devices.json')
    this.receipts = new RemoteSendReceipts(dir, now)
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task)
    this.queue = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  private async load(): Promise<StoredDevice[]> {
    if (this.devices) return this.devices
    if (!this.loading) {
      this.loading = (async () => {
        let text: string
        try {
          text = await readFile(this.file, 'utf8')
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
          throw error
        }
        try {
          const parsed: unknown = JSON.parse(text)
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new SyntaxError('设备表格式无效')
          const document = parsed as Partial<DeviceFile>
          if (document.version !== 1 || !Array.isArray(document.devices)) throw new SyntaxError('设备表格式无效')
          return document.devices
            .filter((device) => typeof device?.id === 'string' && (device.kind === undefined || device.kind === 'phone') && typeof device.tokenHash === 'string' && /^[0-9a-f]{64}$/.test(device.tokenHash))
            .map((device) => normalizeSsh({ ...device, name: cleanName(device.name) }))
        } catch (error) {
          await copyFile(this.file, `${this.file}.corrupt-${createHash('sha256').update(text).digest('hex').slice(0, 16)}`).catch(() => undefined)
          throw error
        }
      })()
    }
    let devices: StoredDevice[]
    try {
      devices = await this.loading
    } catch (error) {
      this.loading = null
      throw error
    }
    if (!this.devices) this.devices = devices
    return this.devices
  }

  private save(candidate: StoredDevice[]): Promise<void> {
    const snapshot: DeviceFile = { version: 1, devices: candidate }
    const run = async (): Promise<void> => {
      await mkdir(dirname(this.file), { recursive: true })
      const temporary = `${this.file}.${process.pid}.${randomUUID()}.tmp`
      try {
        await writeFile(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8')
        await rename(temporary, this.file)
      } catch (error) {
        await unlink(temporary).catch(() => undefined)
        throw error
      }
    }
    const next = this.writing.then(run, run)
    this.writing = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  startPairing(): { code: string; expiresAt: number } {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
    this.pairing = { code, expiresAt: this.now() + REMOTE_PAIRING_TTL_MS, attempts: 0 }
    return { code, expiresAt: this.pairing.expiresAt }
  }

  cancelPairing(): void {
    this.pairing = null
  }

  currentPairing(): { code: string; expiresAt: number } | null {
    if (!this.pairing) return null
    if (this.pairing.expiresAt <= this.now()) {
      this.pairing = null
      return null
    }
    return { code: this.pairing.code, expiresAt: this.pairing.expiresAt }
  }

  async pair(code: unknown, deviceName: unknown, tunnelClientId?: string, agent = false): Promise<PairResult> {
    return this.enqueue(async () => {
      const pairing = this.pairing
      if (!pairing) return { ok: false, error: 'no_pairing' }
      if (pairing.expiresAt <= this.now()) {
        this.pairing = null
        return { ok: false, error: 'expired' }
      }
      const given = typeof code === 'string' ? code.trim() : ''
      const matches = REMOTE_PAIRING_CODE_RE.test(given) &&
        timingSafeEqual(Buffer.from(given.padEnd(6, ' ')), Buffer.from(pairing.code))
      if (!matches) {
        pairing.attempts += 1
        if (pairing.attempts >= MAX_PAIR_ATTEMPTS) {
          this.pairing = null
          return { ok: false, error: 'too_many_attempts' }
        }
        return { ok: false, error: 'invalid_code' }
      }
      const devices = await this.load()
      if (devices.filter((device) => device.revokedAt === null).length >= MAX_DEVICES) {
        return { ok: false, error: 'device_limit' }
      }
      this.pairing = null
      const token = randomBytes(32).toString('base64url')
      const device: StoredDevice = {
        id: `device-${randomUUID()}`,
        name: cleanName(deviceName),
        kind: 'phone',
        createdAt: this.now(),
        lastSeenAt: null,
        revokedAt: null,
        tokenHash: hashToken(token),
        ...(tunnelClientId ? { tunnelClientId } : {}),
        ...(agent ? { agent: true as const } : {})
      }
      const next = [...devices, device]
      await this.save(next)
      this.devices = next
      return { ok: true, device: summaryOf(device), token }
    })
  }

  allowShare(code: string, sessionId: string): void {
    this.shares.set(hashToken(code), sessionId)
  }

  // 换邀请码：只作废这个会话旧的加入码，已在看的人不受影响
  rotateShare(code: string, sessionId: string): void {
    for (const [hash, target] of this.shares) if (target === sessionId) this.shares.delete(hash)
    this.shares.set(hashToken(code), sessionId)
  }

  dropShare(sessionId: string): string[] {
    for (const [hash, target] of this.shares) if (target === sessionId) this.shares.delete(hash)
    const removed = this.viewerDevices.filter((device) => device.watchSessionId === sessionId).map((device) => device.id)
    this.viewerDevices = this.viewerDevices.filter((device) => device.watchSessionId !== sessionId)
    return removed
  }

  // 只查邀请码对应哪个共享会话，不发令牌：主机先问人，同意后再 pairViewer
  shareFor(code: unknown): { sessionId: string; deviceName: (value: unknown) => string } | null {
    const given = typeof code === 'string' ? code.trim() : ''
    const sessionId = given ? this.shares.get(hashToken(given)) : undefined
    return sessionId ? { sessionId, deviceName: cleanName } : null
  }

  pairViewer(code: unknown, deviceName: unknown, maxViewers: number): ViewerPairResult {
    const given = typeof code === 'string' ? code.trim() : ''
    const sessionId = given ? this.shares.get(hashToken(given)) : undefined
    if (!sessionId) return { ok: false, error: 'invalid_code' }
    if (this.viewerDevices.filter((device) => device.watchSessionId === sessionId).length >= maxViewers) return { ok: false, error: 'device_limit' }
    const token = randomBytes(32).toString('base64url')
    const device: StoredDevice = {
      id: `viewer-${randomUUID()}`,
      name: cleanName(deviceName),
      kind: 'viewer',
      createdAt: this.now(),
      lastSeenAt: this.now(),
      revokedAt: null,
      tokenHash: hashToken(token),
      watchSessionId: sessionId
    }
    this.viewerDevices = [...this.viewerDevices, device]
    return { ok: true, device: summaryOf(device), token }
  }

  viewers(sessionId: string): RemoteDeviceSummary[] {
    return this.viewerDevices.filter((device) => device.watchSessionId === sessionId).map(summaryOf)
  }

  removeViewer(id: string): boolean {
    const before = this.viewerDevices.length
    this.viewerDevices = this.viewerDevices.filter((device) => device.id !== id)
    return this.viewerDevices.length !== before
  }

  async authenticate(token: string): Promise<RemoteDeviceSummary | null> {
    if (!token) return null
    const hash = hashToken(token)
    const viewer = this.viewerDevices.find((item) => sameHash(item.tokenHash, hash))
    if (viewer) {
      viewer.lastSeenAt = this.now()
      return summaryOf(viewer)
    }
    const devices = await this.load()
    const device = devices.find((item) => item.revokedAt === null && sameHash(item.tokenHash, hash))
    if (!device) return null
    const now = this.now()
    device.lastSeenAt = now
    if (now - (this.lastSeenWrittenAt.get(device.id) ?? 0) >= LAST_SEEN_WRITE_INTERVAL_MS) {
      this.lastSeenWrittenAt.set(device.id, now)
      void this.enqueue(async () => {
        await this.save(this.devices ?? devices).catch(() => undefined)
      })
    }
    return summaryOf(device)
  }

  async list(): Promise<RemoteDeviceRecord[]> {
    return (await this.load()).map(({ tokenHash: _hash, ...record }) => ({ ...record }))
  }

  async revoke(id: string): Promise<boolean> {
    return this.enqueue(async () => {
      const devices = await this.load()
      const device = devices.find((item) => item.id === id && item.revokedAt === null)
      if (!device) return false
      const now = this.now()
      const next = devices.map((item) => (item.id === id ? { ...item, revokedAt: now, ssh: false, desktop: false } : item))
      await this.save(next)
      this.devices = next
      return true
    })
  }

  async renameDevice(id: string, name: string): Promise<RemoteDeviceSummary | null> {
    return this.enqueue(async () => {
      const devices = await this.load()
      const device = devices.find((item) => item.id === id && item.revokedAt === null)
      if (!device) return null
      const clean = cleanName(name)
      const next = devices.map((item) => (item.id === id ? { ...item, name: clean } : item))
      await this.save(next)
      this.devices = next
      return summaryOf({ ...device, name: clean })
    })
  }

  async markAgent(id: string): Promise<RemoteDeviceSummary | null> {
    return this.enqueue(async () => {
      const devices = await this.load()
      const device = devices.find((item) => item.id === id && item.revokedAt === null)
      if (!device) return null
      const next = devices.map((item) => (item.id === id ? { ...item, agent: true as const } : item))
      await this.save(next)
      this.devices = next
      return summaryOf({ ...device, agent: true })
    })
  }

  /** 控制端交来的公钥；换了钥匙就把 SSH 开关关掉，旧钥匙那行要用户自己删 */
  async setSshKey(id: string, publicKey: unknown): Promise<{ ok: true; changed: boolean } | { ok: false; error: 'invalid_key' | 'not_found' }> {
    const key = parseSshEd25519PublicKey(publicKey)
    if (!key) return { ok: false, error: 'invalid_key' }
    return this.enqueue(async () => {
      const devices = await this.load()
      const device = devices.find((item) => item.id === id && item.revokedAt === null && item.kind !== 'viewer')
      if (!device) return { ok: false, error: 'not_found' }
      if (device.sshPublicKey === key) return { ok: true, changed: false }
      const next = devices.map((item) => (item.id === id ? { ...item, sshPublicKey: key, ssh: false, desktop: false } : item))
      await this.save(next)
      this.devices = next
      return { ok: true, changed: true }
    })
  }

  /** SSH 完全控制开关：只在被控端设置里调用；设备得有公钥、没被吊销 */
  async setSsh(id: string, on: boolean): Promise<boolean> {
    return this.enqueue(async () => {
      const devices = await this.load()
      const device = devices.find((item) => item.id === id && item.revokedAt === null)
      if (!device || (on && !device.sshPublicKey)) return false
      const next = devices.map((item) => (item.id === id ? { ...item, ssh: on, desktop: on && item.desktop === true } : item))
      await this.save(next)
      this.devices = next
      return true
    })
  }

  async setDesktop(id: string, on: boolean): Promise<boolean> {
    return this.enqueue(async () => {
      const devices = await this.load()
      const device = devices.find(item => item.id === id && item.revokedAt === null && item.kind !== 'viewer')
      if (!device || (on && (!device.ssh || !device.sshPublicKey || !device.tunnelClientId))) return false
      const next = devices.map(item => item.id === id ? { ...item, desktop: on } : item)
      await this.save(next)
      this.devices = next
      return true
    })
  }

  async forget(id: string): Promise<boolean> {
    return this.enqueue(async () => {
      const devices = await this.load()
      const index = devices.findIndex((item) => item.id === id && item.revokedAt !== null)
      if (index < 0) return false
      const next = devices.filter((item) => item.id !== id)
      await this.save(next)
      this.devices = next
      return true
    })
  }
}

function normalizeSsh(device: StoredDevice): StoredDevice {
  const { sshPublicKey, ssh, desktop, ...rest } = device
  const key = sshPublicKey === undefined ? null : parseSshEd25519PublicKey(sshPublicKey)
  return key ? { ...rest, sshPublicKey: key, ssh: ssh === true && rest.revokedAt === null, ...(desktop === true && ssh === true && rest.tunnelClientId && rest.revokedAt === null ? { desktop: true } : {}) } : rest
}

function summaryOf(device: StoredDevice): RemoteDeviceSummary {
  if (device.kind === 'viewer') return { id: device.id, name: device.name, kind: 'viewer', createdAt: device.createdAt, lastSeenAt: device.lastSeenAt, ...(device.watchSessionId ? { watchSessionId: device.watchSessionId } : {}) }
  return { id: device.id, name: device.name, kind: 'phone', createdAt: device.createdAt, lastSeenAt: device.lastSeenAt, ...(device.tunnelClientId ? { tunnelClientId: device.tunnelClientId } : {}), ...(device.agent ? { agent: true as const } : {}), ...(device.ssh ? { ssh: true } : {}), ...(device.ssh && device.desktop ? { desktop: true } : {}) }
}
