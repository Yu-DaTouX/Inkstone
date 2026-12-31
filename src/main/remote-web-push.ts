import {
  createCipheriv,
  createHash,
  createECDH,
  createPrivateKey,
  createPublicKey,
  createSign,
  generateKeyPairSync,
  hkdfSync,
  randomBytes
} from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { backupCorruptOnce, readStrictJson, validatePersistedDocument, writeIfUnchanged } from './persisted-document'
import { dirname, join } from 'node:path'
import { decodeBase64Url, encodeBase64Url } from '../shared/base64url'
import type { RemoteWebPushSubscription } from '../shared/remote-protocol'
import { pick } from '../shared/ui-lang'
import { atomicWriteFile } from './atomic-write'
import { isPrivateHost } from './browser/network-boundary'

const PUSH_RECORD_SIZE = 4096
const VAPID_TTL_SEC = 12 * 60 * 60
const PUSH_TIMEOUT_MS = 10_000
const PUSH_DEDUPE_MS = 1_500
const MAX_SUBSCRIPTIONS = 64

interface VapidKeys {
  publicKey: string
  privateKeyPem: string
}

interface StoredPushData {
  version: 1
  vapid: VapidKeys
  subscriptions: Record<string, RemoteWebPushSubscription>
}

export interface WebPushNotice {
  kind: 'approval' | 'question' | 'done' | 'error'
  sessionId?: string
  title: string
  body: string
  tag: string
  urgency?: 'high' | 'normal'
  at: number
}

export type WebPushFetch = (input: string, init: RequestInit) => Promise<{ ok: boolean; status: number }>

const UNCOMPRESSED_P256_BYTES = 65
const AUTH_SECRET_BYTES = 16

function toB64u(buf: Uint8Array): string {
  return encodeBase64Url(buf)
}

function fromB64u(text: string): Buffer {
  return Buffer.from(decodeBase64Url(text))
}

export function validatePushEndpoint(endpoint: unknown): string | null {
  if (typeof endpoint !== 'string') return null
  const trimmed = endpoint.trim()
  if (!trimmed || trimmed.length > 2048) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password) return null
  if (!parsed.hostname || isPrivateHost(parsed.hostname)) return null
  return parsed.toString()
}

export function validatePushSubscription(value: unknown): RemoteWebPushSubscription | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const endpoint = validatePushEndpoint(raw.endpoint)
  if (!endpoint) return null
  const keys = raw.keys as Record<string, unknown> | undefined
  if (!keys || typeof keys !== 'object') return null
  if (typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string') return null
  try {
    const p256dh = fromB64u(keys.p256dh)
    const auth = fromB64u(keys.auth)
    if (p256dh.length !== UNCOMPRESSED_P256_BYTES || p256dh[0] !== 0x04) return null
    if (auth.length !== AUTH_SECRET_BYTES) return null
    return { endpoint, keys: { p256dh: toB64u(p256dh), auth: toB64u(auth) } }
  } catch {
    return null
  }
}

export function generateVapidKeys(): VapidKeys {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const spki = publicKey.export({ format: 'der', type: 'spki' })
  // SubjectPublicKeyInfo for P-256 ends with the 65-byte uncompressed point (0x04 || X || Y)
  const rawPublic = spki.subarray(spki.length - UNCOMPRESSED_P256_BYTES)
  if (rawPublic.length !== UNCOMPRESSED_P256_BYTES || rawPublic[0] !== 0x04) {
    throw new Error('unexpected P-256 SPKI public key layout')
  }
  return {
    publicKey: toB64u(rawPublic),
    privateKeyPem: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString('utf8')
  }
}

export function createVapidAuthorization(
  endpoint: string,
  vapid: VapidKeys,
  subject = 'mailto:inkstone@localhost',
  nowSec = Math.floor(Date.now() / 1000)
): string {
  const audience = new URL(endpoint).origin
  const header = toB64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const claims = toB64u(Buffer.from(JSON.stringify({ aud: audience, exp: nowSec + VAPID_TTL_SEC, sub: subject })))
  const signingInput = `${header}.${claims}`
  const signer = createSign('sha256')
  signer.update(signingInput)
  signer.end()
  const sig = signer.sign({ key: createPrivateKey(vapid.privateKeyPem), dsaEncoding: 'ieee-p1363' })
  return `vapid t=${signingInput}.${toB64u(sig)}, k=${vapid.publicKey}`
}

/**
 * RFC 8291 (aes128gcm) message encryption for Web Push.
 */
export function encryptWebPushPayload(
  subscription: RemoteWebPushSubscription,
  plaintext: Uint8Array
): Buffer {
  const uaPublic = fromB64u(subscription.keys.p256dh)
  const authSecret = fromB64u(subscription.keys.auth)
  const asEcdh = createECDH('prime256v1')
  asEcdh.generateKeys()
  const asPublic = asEcdh.getPublicKey(null, 'uncompressed')
  const sharedSecret = asEcdh.computeSecret(uaPublic)
  const salt = randomBytes(16)

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'ascii'), uaPublic, asPublic])
  const ikm = Buffer.from(hkdfSync('sha256', sharedSecret, authSecret, keyInfo, 32))
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'ascii'), 16))
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'ascii'), 12))

  // RFC 8188 final record delimiter 0x02
  const padded = Buffer.concat([Buffer.from(plaintext), Buffer.from([0x02])])
  const cipher = createCipheriv('aes-128-gcm', cek, nonce)
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()])

  const header = Buffer.alloc(16 + 4 + 1 + asPublic.length)
  salt.copy(header, 0)
  header.writeUInt32BE(PUSH_RECORD_SIZE, 16)
  header.writeUInt8(asPublic.length, 20)
  asPublic.copy(header, 21)

  return Buffer.concat([header, encrypted])
}

export function buildPushNoticeFromEvent(channel: string, payload: unknown): WebPushNotice | null {
  const box = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
  if (box.silent === true) return null
  const sessionId = typeof box.sessionId === 'string' && box.sessionId ? box.sessionId : undefined
  const at = Date.now()
  if (channel === 'approval') {
    return {
      kind: 'approval',
      sessionId,
      title: pick('砚 · 等待确认', 'Inkstone · Approval Needed'),
      body: pick('有一个敏感操作需要你在手机或电脑上确认', 'An action is waiting for your approval'),
      tag: `approval:${typeof box.id === 'string' ? box.id : sessionId ?? 'global'}`,
      urgency: 'high',
      at
    }
  }
  if (channel === 'ui-request') {
    return {
      kind: 'question',
      sessionId,
      title: pick('砚 · 等你回答', 'Inkstone · Question Waiting'),
      body: pick('Agent 正在等你回答一个问题', 'The agent is waiting for your answer'),
      tag: `question:${typeof box.id === 'string' ? box.id : sessionId ?? 'global'}`,
      urgency: 'high',
      at
    }
  }
  if (channel === 'turn-settled') {
    const outcome = box.outcome
    if (outcome === 'failed') {
      return {
        kind: 'error',
        sessionId,
        title: pick('砚 · 任务中断', 'Inkstone · Run Failed'),
        body: pick('当前会话运行出错，点击查看详情', 'A session run failed. Tap to view details'),
        tag: `done:${sessionId ?? 'global'}`,
        urgency: 'normal',
        at
      }
    }
    if (outcome === 'completed') {
      return {
        kind: 'done',
        sessionId,
        title: pick('砚 · 任务完成', 'Inkstone · Task Finished'),
        body: pick('本轮回复已完成，点击查看结果', 'The turn is complete. Tap to view the result'),
        tag: `done:${sessionId ?? 'global'}`,
        urgency: 'normal',
        at
      }
    }
    return null
  }
  if (channel === 'agent-error') {
    return {
      kind: 'error',
      sessionId,
      title: pick('砚 · 运行异常', 'Inkstone · Agent Error'),
      body: pick('会话遇到错误，点击查看', 'A session encountered an error. Tap to inspect'),
      tag: `error:${sessionId ?? 'global'}`,
      urgency: 'normal',
      at
    }
  }
  return null
}

export class RemoteWebPush {
  private readonly filePath: string
  private data: StoredPushData | null = null
  private loading: Promise<StoredPushData> | null = null
  private readonly recentTags = new Map<string, number>()

  constructor(
    dataDir: string,
    private readonly opts: {
      fetchImpl?: WebPushFetch
      log?: (text: string, level?: 'info' | 'error') => void
    } = {}
  ) {
    this.filePath = join(dataDir, 'remote-web-push.json')
  }

  private async load(): Promise<StoredPushData> {
    if (this.data) return this.data
    this.loading ??= (async () => {
      let damaged: string | undefined
      let data = await readStrictJson<StoredPushData | null>(this.filePath, (value, text) => {
        const raw = validatePersistedDocument(value, { vapid: 'object', subscriptions: 'object' }) as unknown as StoredPushData
        if (raw.version !== 1 || typeof raw.vapid.privateKeyPem !== 'string') throw new TypeError(this.filePath)
        const key = createPublicKey(createPrivateKey(raw.vapid.privateKeyPem))
        const spki = key.export({ format: 'der', type: 'spki' })
        if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1' || toB64u(spki.subarray(-UNCOMPRESSED_P256_BYTES)) !== raw.vapid.publicKey) throw new TypeError(this.filePath)
        for (const [id, sub] of Object.entries(raw.subscriptions)) {
          const valid = validatePushSubscription(sub)
          if (valid) raw.subscriptions[id] = valid
          else {
            damaged = text
            delete raw.subscriptions[id]
          }
        }
        return raw
      }, () => null)
      if (!data) {
        data = { version: 1, vapid: generateVapidKeys(), subscriptions: {} }
        await atomicWriteFile(this.filePath, JSON.stringify(data, null, 2), { createOnly: true, mode: 0o600 })
      } else if (damaged !== undefined) {
        await backupCorruptOnce(this.filePath, damaged)
        await writeIfUnchanged(this.filePath, damaged, JSON.stringify(data, null, 2))
      }
      this.data = data
      return data
    })().finally(() => {
      this.loading = null
    })
    return this.loading
  }

  private async save(): Promise<void> {
    if (!this.data) return
    await mkdir(dirname(this.filePath), { recursive: true })
    await atomicWriteFile(this.filePath, JSON.stringify(this.data, null, 2))
  }

  async vapidPublicKey(): Promise<string> {
    return (await this.load()).vapid.publicKey
  }

  async endpointHash(deviceId: string): Promise<string | undefined> {
    const endpoint = (await this.load()).subscriptions[deviceId]?.endpoint
    return endpoint ? createHash('sha256').update(endpoint).digest('hex') : undefined
  }

  async subscribe(deviceId: string, subscription: RemoteWebPushSubscription): Promise<boolean> {
    const valid = validatePushSubscription(subscription)
    if (!valid) return false
    const data = await this.load()
    if (!data.subscriptions[deviceId] && Object.keys(data.subscriptions).length >= MAX_SUBSCRIPTIONS) {
      const oldest = Object.keys(data.subscriptions)[0]
      if (oldest) delete data.subscriptions[oldest]
    }
    data.subscriptions[deviceId] = valid
    await this.save()
    return true
  }

  async unsubscribe(deviceId: string, endpoint?: string): Promise<boolean> {
    const data = await this.load()
    const current = data.subscriptions[deviceId]
    if (!current) return false
    if (endpoint && current.endpoint !== endpoint) return false
    delete data.subscriptions[deviceId]
    await this.save()
    return true
  }

  async clearAll(): Promise<void> {
    const data = await this.load()
    if (Object.keys(data.subscriptions).length === 0) return
    data.subscriptions = {}
    await this.save()
  }

  async resetVapidKeys(): Promise<void> {
    this.data = { version: 1, vapid: generateVapidKeys(), subscriptions: {} }
    await this.save()
  }

  async subscriptionCount(): Promise<number> {
    return Object.keys((await this.load()).subscriptions).length
  }

  async notify(notice: WebPushNotice): Promise<void> {
    const now = Date.now()
    for (const [tag, at] of this.recentTags) {
      if (now - at > PUSH_DEDUPE_MS) this.recentTags.delete(tag)
    }
    if (this.recentTags.has(notice.tag)) return
    this.recentTags.set(notice.tag, now)

    const data = await this.load()
    const entries = Object.entries(data.subscriptions)
    if (!entries.length) return

    const fetchFn: WebPushFetch = this.opts.fetchImpl ?? ((input, init) => fetch(input, init))
    let changed = false

    await Promise.all(entries.map(async ([deviceId, subscription]) => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), PUSH_TIMEOUT_MS)
      timer.unref?.()
      try {
        const payloadBytes = Buffer.from(JSON.stringify({ ...notice, deviceId }), 'utf8')
        const body = encryptWebPushPayload(subscription, payloadBytes)
        const authorization = createVapidAuthorization(subscription.endpoint, data.vapid)
        const res = await fetchFn(subscription.endpoint, {
          method: 'POST',
          headers: {
            authorization,
            'content-encoding': 'aes128gcm',
            'content-type': 'application/octet-stream',
            ttl: '300',
            urgency: notice.urgency ?? 'normal'
          },
          body: new Uint8Array(body),
          signal: controller.signal
        })
        if (res.status === 404 || res.status === 410) {
          delete data.subscriptions[deviceId]
          changed = true
        } else if (!res.ok) {
          this.opts.log?.(pick(`Web Push 发送失败（${res.status}）`, `Web Push failed (${res.status})`), 'error')
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        this.opts.log?.(pick(`Web Push 请求异常：${msg}`, `Web Push error: ${msg}`), 'error')
      } finally {
        clearTimeout(timer)
      }
    }))

    if (changed) await this.save().catch(() => undefined)
  }
}
