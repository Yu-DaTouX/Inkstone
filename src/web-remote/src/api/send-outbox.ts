import { randomBytes } from '@noble/hashes/utils.js'
import { REMOTE_SEND_TTL_MS, type RemoteImageInput } from '@shared/remote-protocol'
import type { RemoteComputerConnection } from '@shared/remote-control'
import { webRelayPrimitives as crypto } from './tunnel'

export interface SendIntent {
  key: string
  at: number
  sessionId: string
  taskId?: string
  mode?: 'steer' | 'followUp'
  text: string
  attachments?: string
}

export function attachmentDigest(images?: RemoteImageInput[]): string | undefined {
  if (!images?.length) return undefined
  return crypto.toB64u(crypto.sha256(crypto.utf8(JSON.stringify(images.map(i => [i.mimeType, i.data])))))
}

// 只保存普通消息，不保存问答、审批或图片字节。桌面内嵌面板不向网页存储写入。
export class SendOutbox {
  private readonly intents = new Map<string, SendIntent>()
  private readonly prefix: string
  private readonly secret: Uint8Array

  constructor(connection: RemoteComputerConnection, private readonly persist: boolean) {
    const scope = crypto.utf8(JSON.stringify([connection.relay.hostKey, connection.deviceId]))
    this.prefix = `yan.send.v1.${crypto.toB64u(crypto.sha256(scope))}.`
    this.secret = crypto.hkdf(crypto.utf8(connection.relay.clientKey), scope, crypto.utf8('inkstone/remote-outbox/v1'), 32)
    this.readNew()
  }

  // 其他标签可能刚写入待确认记录；另一页清掉记录不等于本页已核过回执。
  private readNew(): void {
    if (!this.persist) return
    try {
      for (const name of Object.keys(localStorage)) {
        if (!name.startsWith(this.prefix) || this.intents.has(name.slice(this.prefix.length))) continue
        try {
          const bytes = crypto.fromB64u(localStorage.getItem(name) ?? '')
          const entry: SendIntent = JSON.parse(crypto.text(crypto.decrypt(this.secret, bytes.slice(0, 12), bytes.slice(12))))
          if (name !== this.prefix + entry.key || !this.live(entry)) localStorage.removeItem(name)
          else this.intents.set(entry.key, entry)
        } catch { localStorage.removeItem(name) }
      }
    } catch { /* 禁止本地存储时保留内存中的待确认记录。 */ }
  }

  private live(entry: SendIntent): boolean {
    const age = Date.now() - entry.at
    return age >= 0 && age < REMOTE_SEND_TTL_MS / 2
  }

  latest(sessionId: string, text?: string, attachments?: string): SendIntent | undefined {
    this.readNew()
    let latest: SendIntent | undefined
    for (const item of this.intents.values()) {
      if (!this.live(item)) { this.remove(item.key); continue }
      if (item.sessionId !== sessionId || (text !== undefined && (item.text !== text || item.attachments !== attachments))) continue
      if (!latest || item.at >= latest.at) latest = item
    }
    return latest
  }

  put(entry: SendIntent): void {
    this.intents.set(entry.key, entry)
    if (!this.persist) return
    try {
      const iv = randomBytes(12)
      const sealed = crypto.encrypt(this.secret, iv, crypto.utf8(JSON.stringify(entry)))
      const bytes = new Uint8Array(iv.length + sealed.length)
      bytes.set(iv)
      bytes.set(sealed, iv.length)
      localStorage.setItem(this.prefix + entry.key, crypto.toB64u(bytes))
    } catch { /* 存储不可用不阻塞本次发送。 */ }
  }

  remove(key: string): void {
    this.intents.delete(key)
    if (this.persist) {
      try { localStorage.removeItem(this.prefix + key) } catch { /* storage unavailable */ }
    }
  }

  clear(): void {
    this.readNew()
    for (const key of this.intents.keys()) this.remove(key)
  }
}
