import { randomBytes } from '@noble/hashes/utils.js'
import type { RemoteComputerConnection } from '@shared/remote-control'
import type { HistoryMessage, SessionListItem } from './client'
import { webRelayPrimitives as crypto } from './tunnel'

type Point = { id: string; offset: number }
type Entry = { sid: string; messages: HistoryMessage[] }
export interface SavedDraft { text: string; lostImages?: boolean; rejected?: boolean }

// 按配对隔离，缓存不参与事件游标、队列或审批判定。存储不可用时仍能正常联网阅读。
export class ReadingCache {
  private readonly prefix: string
  private readonly key: Uint8Array
  private order: string[]
  private pending = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(connection: RemoteComputerConnection, private enabled: boolean) {
    const scope = crypto.utf8(JSON.stringify([connection.relay.hostKey, connection.deviceId]))
    this.prefix = `yan.read.v1.${crypto.toB64u(crypto.sha256(scope))}.`
    this.key = crypto.hkdf(crypto.utf8(connection.relay.clientKey), scope, crypto.utf8('inkstone/reading/v1'), 32)
    this.order = this.get<string[]>('order') ?? []
  }

  private path(name: string): string {
    return this.prefix + crypto.toB64u(crypto.sha256(crypto.utf8(name)))
  }

  private get<T>(name: string): T | undefined {
    if (!this.enabled) return
    try {
      const value = localStorage.getItem(this.path(name))
      if (!value) return
      const bytes = crypto.fromB64u(value)
      const record = JSON.parse(crypto.text(crypto.decrypt(this.key, bytes.slice(0, 12), bytes.slice(12))))
      if (record.name === name) return record.data as T
    } catch { /* 缓存损坏时等网络结果。 */ }
  }

  private put(name: string, data: unknown): boolean {
    if (!this.enabled) return false
    try {
      const iv = randomBytes(12)
      const plain = crypto.utf8(JSON.stringify({ name, data }))
      if (plain.length > 128 * 1024) {
        if (!name.startsWith('draft:')) localStorage.removeItem(this.path(name))
        return false
      }
      const sealed = crypto.encrypt(this.key, iv, plain)
      const bytes = new Uint8Array(iv.length + sealed.length)
      bytes.set(iv); bytes.set(sealed, iv.length)
      localStorage.setItem(this.path(name), crypto.toB64u(bytes))
      return true
    } catch { return false }
  }

  index(): SessionListItem[] { return this.get<SessionListItem[]>('index') ?? [] }
  saveIndex(rows: SessionListItem[]): void { this.put('index', rows.slice(0, 150)) }
  last(): string | undefined { return this.get<string>('active') }
  open(sid: string): HistoryMessage[] {
    this.put('active', sid)
    const entry = this.get<Entry>('page:' + sid)
    return entry?.sid === sid ? entry.messages : []
  }
  save(sid: string, messages: HistoryMessage[]): void {
    if (!this.enabled) return
    clearTimeout(this.pending.get(sid))
    this.pending.set(sid, setTimeout(() => {
      this.pending.delete(sid)
      const order = [sid, ...this.order.filter(id => id !== sid)]
      this.order = order.slice(0, 6)
      for (const id of order.slice(6)) this.evict(id)
      this.put('order', this.order)
      this.put('page:' + sid, { sid, messages: messages.slice(-150) })
    }, 100))
  }
  point(sid: string): Point | undefined { return this.get<Point>('point:' + sid) }
  remember(sid: string, point: Point | null): void { this.put('point:' + sid, point) }
  /** 没发出去的文字；sid 为 null 是新任务页 */
  draft(sid: string | null): string | undefined {
    const value = this.get<string | SavedDraft>('draft:' + (sid ?? ''))
    return typeof value === 'string' ? value : value?.text
  }
  draftEntry(sid: string | null): SavedDraft | undefined {
    const value = this.get<string | SavedDraft>('draft:' + (sid ?? ''))
    if (typeof value === 'string') return { text: value }
    if (value && typeof value.text === 'string') return value
    return undefined
  }
  saveDraft(sid: string | null, value?: string | SavedDraft): boolean {
    const text = typeof value === 'string' ? value : value?.text ?? ''
    const lostImages = typeof value === 'object' && !!value?.lostImages
    const rejected = typeof value === 'object' && !!value?.rejected
    if (text || lostImages) {
      const record: string | SavedDraft = lostImages || rejected
        ? { text, ...(lostImages ? { lostImages: true } : {}), ...(rejected ? { rejected: true } : {}) }
        : text
      return this.put('draft:' + (sid ?? ''), record)
    }
    try { localStorage.removeItem(this.path('draft:' + (sid ?? ''))); return true } catch { return false }
  }
  evict(sid: string): void {
    if (!this.enabled) return
    try {
      clearTimeout(this.pending.get(sid))
      this.pending.delete(sid)
      localStorage.removeItem(this.path('page:' + sid))
      localStorage.removeItem(this.path('point:' + sid))
      if (this.last() === sid) localStorage.removeItem(this.path('active'))
    } catch { /* 禁止本地存储 */ }
  }
  clear(): void {
    for (const timer of this.pending.values()) clearTimeout(timer)
    this.pending.clear()
    this.enabled = false
    try {
      for (const name of Object.keys(localStorage)) if (name.startsWith(this.prefix)) localStorage.removeItem(name)
    } catch { /* 禁止本地存储 */ }
  }
}
