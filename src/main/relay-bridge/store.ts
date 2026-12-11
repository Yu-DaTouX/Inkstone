import { pick } from '../../shared/ui-lang'
import { createHash, randomUUID, type webcrypto } from 'node:crypto'
import { copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readCredentialFile, writeCredentialFile } from '../credential-vault'
import { exportKeyPair, generateKeyPair, importKeyPair, isCurrentKeyPair, randomB64u, sha256, toB64u, type KeyPair } from './crypto'

export const RELAY_PAIR_TTL_MS = 10 * 60_000
const MAX_CLIENTS = 16

export type RelayClientKind = 'phone' | 'viewer'

export interface RelayClient {
  id: string
  key: string
  name: string
  kind: RelayClientKind
  watchSessionId?: string
  addedAt: number
  lastSeenAt: number | null
  revokedAt: number | null
  pairedAt: number | null
  pendingUntil: number | null
}

const KINDS: RelayClientKind[] = ['phone']
const VIEWER_NAME_MAX = 60

// version 2：主机密钥换成 X25519。读到 version 1（P-256）时换新密钥并清掉旧配对
const STATE_VERSION = 2

interface StoredState {
  version: typeof STATE_VERSION
  secret: string
  hostKey: webcrypto.JsonWebKey
  clients: RelayClient[]
}

const hash = (code: string) => createHash('sha256').update(code).digest('hex')

export async function roomIdFor(secret: string): Promise<string> {
  return toB64u(await sha256(new TextEncoder().encode(`reef-room:${secret}`))).slice(0, 22)
}

export class RelayBridgeStore {
  private readonly file: string
  private state: StoredState | null = null
  private key: KeyPair | null = null
  private writing: Promise<void> = Promise.resolve()
  private readonly codes = new Map<string, { kind: RelayClientKind | 'any'; expiresAt: number }>()
  private readonly shareCodes = new Map<string, string>()

  constructor(dir: string, private readonly now: () => number = Date.now) {
    this.file = join(dir, 'relay-bridge.json')
  }

  private loading: Promise<StoredState> | null = null

  private async load(): Promise<StoredState> {
    if (this.state) return this.state
    this.loading ??= this.readState().finally(() => {
      this.loading = null
    })
    return this.loading
  }

  private async readState(): Promise<StoredState> {
    const text = await readCredentialFile(this.file)
    if (text === null) return this.createFreshState()
    try {
      const parsed = JSON.parse(text) as Omit<Partial<StoredState>, 'version'> & { version?: number }
      if (parsed?.version === 1 && typeof parsed.secret === 'string' && parsed.hostKey && Array.isArray(parsed.clients)) return this.migrateFromP256(parsed.secret)
      if (parsed?.version === STATE_VERSION && typeof parsed.secret === 'string' && parsed.hostKey && isCurrentKeyPair(parsed.hostKey) && Array.isArray(parsed.clients)) {
        const state: StoredState = {
          version: STATE_VERSION,
          secret: parsed.secret,
          hostKey: parsed.hostKey,
          clients: parsed.clients
            .filter((c) => typeof c?.id === 'string' && typeof c.key === 'string' && KINDS.includes(c.kind))
            .map((c) => ({
              ...c,
              pairedAt: typeof c.pairedAt === 'number' ? c.pairedAt : (c.revokedAt === null ? c.addedAt : null),
              pendingUntil: typeof c.pendingUntil === 'number' ? c.pendingUntil : null
            }))
        }
        this.state = state
        return state
      }
      throw new Error(pick('中继配对存储格式无效', 'Invalid relay pairing store format'))
    } catch (error) {
      const backup = `${this.file}.${hash(text).slice(0, 16)}.corrupt`
      await copyFile(this.file, backup).catch(() => undefined)
      throw error
    }
  }

  // 旧的 P-256 主机密钥和手机配对在新协议下都用不了：换新密钥、清空配对，保留中继房间
  private async migrateFromP256(secret: string): Promise<StoredState> {
    this.onMigrated?.()
    return this.createFreshState(secret)
  }

  onMigrated: (() => void) | null = null

  private async createFreshState(secret = randomB64u(24)): Promise<StoredState> {
    const pair = await generateKeyPair()
    const state: StoredState = { version: STATE_VERSION, secret, hostKey: (await exportKeyPair(pair)) as webcrypto.JsonWebKey, clients: [] }
    try {
      await this.save(state)
    } catch (error) {
      this.state = null
      this.key = null
      throw error
    }
    this.state = state
    this.key = pair
    return state
  }

  private save(state: StoredState | null = this.state, background = false): Promise<void> {
    const snapshot = JSON.stringify(state ?? this.state, null, 2)
    const write = (): Promise<void> => writeCredentialFile(this.file, `${snapshot}\n`, { background })
    const task = this.writing.then(write, write)
    this.writing = task.catch(() => undefined)
    return task
  }

  private queue: Promise<unknown> = Promise.resolve()

  private mutate<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task)
    this.queue = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  async hostKey(): Promise<KeyPair> {
    const state = await this.load()
    this.key ??= await importKeyPair(state.hostKey as Parameters<typeof importKeyPair>[0])
    return this.key
  }

  async secret(): Promise<string> {
    return (await this.load()).secret
  }

  startPairing(kind: RelayClientKind | 'any'): { code: string; expiresAt: number } {
    const code = randomB64u(16)
    const expiresAt = this.now() + RELAY_PAIR_TTL_MS
    for (const [h, entry] of this.codes) if (entry.expiresAt <= this.now()) this.codes.delete(h)
    this.codes.set(hash(code), { kind, expiresAt })
    return { code, expiresAt }
  }

  pairingCodeActive(code: string): boolean {
    const entry = this.codes.get(hash(code))
    return !!entry && entry.expiresAt > this.now()
  }

  private async expireLocked(state: StoredState): Promise<string[]> {
    const now = this.now()
    const expired = state.clients.filter((c) => c.revokedAt === null && c.pairedAt === null && c.pendingUntil !== null && c.pendingUntil <= now)
    if (!expired.length) return []
    const ids = new Set(expired.map((c) => c.id))
    state.clients = state.clients.map((c) => (ids.has(c.id) ? { ...c, revokedAt: now } : c))
    await this.save(this.state, true).catch(() => undefined)
    return [...ids]
  }

  async expireUnpaired(): Promise<string[]> {
    return this.mutate(async () => this.expireLocked(await this.load()))
  }

  allowShare(code: string, sessionId: string): void {
    this.shareCodes.set(hash(code), sessionId)
  }

  dropShare(sessionId: string): void {
    for (const [key, target] of this.shareCodes) if (target === sessionId) this.shareCodes.delete(key)
  }

  shareActive(sessionId: string | undefined): boolean {
    return !!sessionId && [...this.shareCodes.values()].includes(sessionId)
  }

  private viewer(clientKey: string, name: string, code: string | undefined): { ok: true; client: RelayClient } | { ok: false; reason: string } {
    const sessionId = code ? this.shareCodes.get(hash(code)) : undefined
    if (!sessionId) return { ok: false, reason: pick('共享已结束或邀请无效，请向对方重新要邀请', 'Sharing has ended or the invite is invalid. Ask for a new invite') }
    const now = this.now()
    return {
      ok: true,
      client: {
        id: `viewer-${randomUUID()}`,
        key: clientKey,
        name: (name || pick('未命名设备', 'Unnamed device')).replace(/[\u0000-\u001f]/g, '').slice(0, VIEWER_NAME_MAX),
        kind: 'viewer',
        watchSessionId: sessionId,
        addedAt: now,
        lastSeenAt: now,
        revokedAt: null,
        pairedAt: now,
        pendingUntil: null
      }
    }
  }

  authenticate(clientKey: string, name: string, code: string | undefined, declared?: RelayClientKind): Promise<{ ok: true; client: RelayClient } | { ok: false; reason: string }> {
    if (declared === 'viewer') return Promise.resolve(this.viewer(clientKey, name, code))
    return this.mutate(async () => {
      const state = await this.load()
      await this.expireLocked(state)
      const known = state.clients.find((c) => c.key === clientKey)
      if (known && known.revokedAt === null) {
        const now = this.now()
        const next = state.clients.map((c) => (c.id === known.id ? { ...c, lastSeenAt: now } : c))
        state.clients = next
        void this.save(this.state, true).catch(() => undefined)
        return { ok: true, client: { ...known, lastSeenAt: now } }
      }
      if (known && known.revokedAt !== null && !code) return { ok: false, reason: pick('这台设备已被撤销，请重新配对', 'This device was revoked. Pair again') }
      if (!code) return { ok: false, reason: pick('需要配对：请在电脑上生成中继配对二维码', 'Pairing required: generate a relay pairing QR code on the computer') }
      const h = hash(code)
      const entry = this.codes.get(h)
      if (!entry || entry.expiresAt <= this.now()) return { ok: false, reason: pick('配对码无效或已过期，请在电脑上重新生成', 'Pairing code is invalid or expired. Generate a new one on the computer') }
      if (entry.kind === 'viewer' || (declared !== undefined && entry.kind !== 'any' && entry.kind !== declared)) {
        return { ok: false, reason: pick('这个配对码不属于这类设备，请在电脑上重新生成', 'This pairing code is not for this kind of device. Generate a new one on the computer') }
      }
      const kind: RelayClientKind = entry.kind === 'any' ? (declared ?? 'phone') : entry.kind
      if (state.clients.filter((c) => c.revokedAt === null).length >= MAX_CLIENTS) {
        return { ok: false, reason: pick('已配对的设备太多，请先在电脑上移除不用的', 'Too many paired devices. Remove unused ones on the computer first') }
      }
      const now = this.now()
      const client: RelayClient = {
        id: `relay-${randomUUID()}`,
        key: clientKey,
        name: (name || pick('未命名设备', 'Unnamed device')).replace(/[\u0000-\u001f]/g, '').slice(0, 60),
        kind,
        addedAt: now,
        lastSeenAt: now,
        revokedAt: null,
        pairedAt: null,
        pendingUntil: now + RELAY_PAIR_TTL_MS
      }
      const next = [...state.clients.filter((c) => c.key !== clientKey), client]
      await this.save({ ...state, clients: next })
      state.clients = next
      this.codes.delete(h)
      return { ok: true, client: { ...client } }
    })
  }

  markPaired(id: string): Promise<boolean> {
    return this.mutate(async () => {
      const state = await this.load()
      const client = state.clients.find((c) => c.id === id && c.revokedAt === null)
      if (!client || client.pairedAt !== null) return false
      const next = state.clients.map((c) => (c.id === id ? { ...c, pairedAt: this.now(), pendingUntil: null } : c))
      try {
        await this.save({ ...state, clients: next })
      } catch {
        return false
      }
      state.clients = next
      return true
    })
  }

  list(): Promise<RelayClient[]> {
    return this.mutate(async () => {
      const state = await this.load()
      await this.expireLocked(state)
      return state.clients.map((c) => ({ ...c }))
    })
  }

  async isActive(id: string): Promise<boolean> {
    const list = await this.list()
    return list.some((c) => c.id === id && c.revokedAt === null)
  }

  revoke(id: string): Promise<boolean> {
    return this.mutate(async () => {
      const state = await this.load()
      const client = state.clients.find((c) => c.id === id && c.revokedAt === null)
      if (!client) return false
      client.revokedAt = this.now()
      await this.save()
      return true
    })
  }

  forget(id: string): Promise<boolean> {
    return this.mutate(async () => {
      const state = await this.load()
      const next = state.clients.filter((c) => c.id !== id || c.revokedAt === null)
      if (next.length === state.clients.length) return false
      try {
        await this.save({ ...state, clients: next })
      } catch {
        return false
      }
      state.clients = next
      return true
    })
  }

  resetIdentity(): Promise<void> {
    return this.mutate(async () => {
      const state = await this.load()
      const previousKey = this.key
      const pair = await generateKeyPair()
      const next: StoredState = {
        version: STATE_VERSION,
        secret: randomB64u(24),
        hostKey: (await exportKeyPair(pair)) as webcrypto.JsonWebKey,
        clients: []
      }
      try {
        await this.save(next)
      } catch (error) {
        this.state = state
        this.key = previousKey
        throw error
      }
      this.state = next
      this.key = pair
      this.codes.clear()
    })
  }
}
