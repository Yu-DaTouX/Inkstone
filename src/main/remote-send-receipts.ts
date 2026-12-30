import { createHash } from 'node:crypto'
import { copyFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { REMOTE_SEND_TTL_MS } from '../shared/remote-protocol'
import { pick } from '../shared/ui-lang'
import { atomicWriteFile } from './atomic-write'
import type { RemoteOperationResult } from './remote-server'

type Receipt = { id: string; fingerprint: string; at: number; state: 'pending' | 'accepted' | 'rejected'; delivered?: 'started' | 'steered' | 'queued' }

// 重启后任务的忙闲状态可能已经改变；只保留投递枚举，不持久化响应正文。
function deliveryOf(data: unknown): Pick<Receipt, 'delivered'> {
  const delivered = (data as { delivered?: unknown } | null)?.delivered
  return delivered === 'started' || delivered === 'steered' || delivered === 'queued' ? { delivered } : {}
}

const digest = (device: string, key: string): string => createHash('sha256').update(JSON.stringify([device, key])).digest('hex')
const valid = (r: Receipt | null): boolean => !!r && /^[a-f0-9]{64}$/.test(r.id) && Number.isFinite(r.at) && ['accepted', 'pending', 'rejected'].includes(r.state)
const unknown = (): RemoteOperationResult => ({ ok: false, status: 409, code: 'send_uncertain', error: pick('上次发送结果未确认，请核对会话，未重复发送', 'Previous send unconfirmed. Check the conversation; nothing was resent.') })

// 直连和中继共用一份。只串行化落盘，不让一个慢会话阻塞其他会话执行。
export class RemoteSendReceipts {
  private readonly file: string
  private queue = Promise.resolve()
  private entries?: Map<string, Receipt>

  constructor(dir: string, private readonly now: () => number = Date.now) {
    this.file = join(dir, 'remote-send-receipts.json')
  }

  // 每次发送都要先过这里：文件坏了就留底、保住还能认的行，不能让手机从此一条都发不出去
  private async parse(raw: string): Promise<Map<string, Receipt>> {
    let rows: Receipt[] | null = null
    try {
      const json: unknown = JSON.parse(raw)
      if (Array.isArray(json)) rows = json
    } catch {
    }
    const kept = rows?.filter(valid) ?? []
    if (!rows || kept.length < rows.length) {
      const backup = `${this.file}.corrupt-${this.now()}.bak`
      await copyFile(this.file, backup).catch(() => undefined)
      console.warn(`[remote-send-receipts] ${this.file} was corrupt; backed up to ${backup}, kept ${kept.length} receipts`)
    }
    return new Map(kept.map(r => [r.id, r]))
  }

  private transact<T>(fn: (rows: Map<string, Receipt>) => { value: T; save?: boolean }): Promise<T> {
    const next = this.queue.then(async () => {
      if (!this.entries) {
        const raw = await readFile(this.file, 'utf8').catch((e: NodeJS.ErrnoException) => {
          if (e.code === 'ENOENT') return '[]'
          throw e
        })
        this.entries = await this.parse(raw)
      }
      const cutoff = this.now() - REMOTE_SEND_TTL_MS
      const rows = new Map([...this.entries].filter(([, r]) => r.at > cutoff))
      const { value, save } = fn(rows)
      if (save) {
        await atomicWriteFile(this.file, JSON.stringify([...rows.values()]), { durable: true, mode: 0o600 })
        this.entries = rows
      }
      return value
    })
    this.queue = next.then(() => undefined, () => undefined)
    return next
  }

  lookup(device: string, key: string): Promise<Receipt['state'] | 'missing'> {
    return this.transact(rows => ({ value: rows.get(digest(device, key))?.state ?? 'missing' }))
  }

  async execute(device: string, key: string, fingerprint: string, run: () => Promise<RemoteOperationResult>): Promise<RemoteOperationResult> {
    const id = digest(device, key)
    const entry: Receipt = { id, fingerprint, state: 'pending', at: this.now() }
    // 先占位。进程若在送入 Agent 和回执落盘之间退出，重试不能再次执行。
    const prior = await this.transact<Receipt | undefined>(rows => {
      const found = rows.get(id)
      if (found) return { value: found }
      if (rows.size >= 4096) throw new Error('Send receipt limit reached')
      rows.set(id, entry)
      return { value: undefined, save: true }
    })
    if (prior) {
      if (prior.fingerprint !== fingerprint) return { ok: false, status: 409, code: 'idempotency_key_reused', error: pick('请求标识已被使用', 'Request key already used') }
      if (prior.state === 'accepted') return { ok: true, data: { accepted: true, ...deliveryOf(prior) } }
      if (prior.state === 'rejected') return { ok: false, status: 409, code: 'send_rejected', error: pick('上次发送被拒绝，请重新发送', 'The previous send was rejected') }
      return unknown()
    }
    const result = await run()
    if (!result.ok && (result.status ?? 400) >= 500) return unknown()
    await this.transact(rows => {
      if (rows.get(id) !== entry) return { value: undefined }
      rows.set(id, { ...entry, state: result.ok ? 'accepted' : 'rejected', ...(result.ok ? deliveryOf(result.data) : {}) })
      return { value: undefined, save: true }
    })
    return result
  }
}
