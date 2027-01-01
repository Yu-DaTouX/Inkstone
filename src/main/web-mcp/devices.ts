import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteFile } from '../atomic-write'
import { trackPendingWrite } from '../shutdown'

const HOUR = 3600_000
const IDLE = 30 * 24 * HOUR
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
export const opaque = () => randomBytes(32).toString('base64url')

interface Device {
  id: string
  name: string
  createdAt: number
  renewedAt: number
  resource: string
  access: string
  refresh: string
  spent: string[]
}

function tokens() {
  return { access_token: opaque(), refresh_token: opaque(), token_type: 'Bearer', expires_in: HOUR / 1000, scope: 'read' }
}

// 独立于手机令牌库：即使旧版宿主打开同一数据目录，也不能用网页令牌调用远程控制。
export class WebDevices {
  private readonly file: string
  private rows?: Device[]
  private queue: Promise<unknown> = Promise.resolve()
  private blocked = false

  constructor(dir: string, private readonly now: () => number) {
    this.file = join(dir, 'web-mcp-devices.json')
  }

  private run<T>(task: (rows: Device[]) => T | Promise<T>): Promise<T> {
    const result = this.queue.then(async () => {
      if (this.blocked) throw new Error('Web device storage unavailable')
      if (!this.rows) {
        const raw = await readFile(this.file, 'utf8').catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return '[]'
          throw error
        })
        const rows: Device[] = JSON.parse(raw)
        if (!Array.isArray(rows) || rows.length > 20 || !rows.every(row => row?.id?.startsWith('web-') && typeof row.resource === 'string' &&
          Number.isSafeInteger(row.renewedAt) && Array.isArray(row.spent) && [row.access, row.refresh, ...row.spent].every(s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)))) {
          throw new Error('Invalid web device storage')
        }
        this.rows = rows
      }
      return task(this.rows.filter(row => row.renewedAt + IDLE > this.now()))
    })
    this.queue = result.catch(() => undefined)
    return result
  }

  private async save(rows: Device[]) {
    try {
      await trackPendingWrite(atomicWriteFile(this.file, JSON.stringify(rows), { durable: true, strictReplace: true }))
      this.rows = rows
    } catch {
      this.blocked = true
      throw new Error('Web device storage unavailable')
    }
  }

  list() {
    return this.run(rows => rows.map(({ id, name, createdAt, renewedAt }) => ({ id, name, createdAt, renewedAt, kind: 'web' as const })))
  }

  issue(name: string, resource: string) {
    return this.run(async rows => {
      if (rows.length >= 20) return null
      const pair = tokens()
      const createdAt = this.now()
      await this.save([...rows, { id: `web-${randomUUID()}`, name, createdAt, renewedAt: createdAt, resource,
        access: hash(pair.access_token), refresh: hash(pair.refresh_token), spent: [] }])
      return pair
    })
  }

  authenticate(token: string, resource: string) {
    const digest = hash(token)
    return this.run(rows => rows.find(row => row.resource === resource && row.renewedAt + HOUR > this.now() && row.access === digest)?.id ?? null)
  }

  rotate(token: string, resource: string) {
    const digest = hash(token)
    return this.run(async rows => {
      const row = rows.find(item => item.refresh === digest || item.spent.includes(digest))
      if (!row) return null
      // 不裁掉最旧的重放证据；达到保护上限时要求重新登录。
      if (row.refresh !== digest || row.spent.length >= 4096) {
        await this.save(rows.filter(item => item !== row))
        return null
      }
      if (row.resource !== resource) return null
      const pair = tokens()
      const next = { ...row, renewedAt: this.now(), access: hash(pair.access_token), refresh: hash(pair.refresh_token), spent: [...row.spent, digest] }
      await this.save(rows.map(item => item === row ? next : item))
      return pair
    })
  }

  revoke(id: string) {
    return this.run(async rows => {
      const next = rows.filter(item => item.id !== id)
      if (next.length === rows.length) return false
      await this.save(next)
      return true
    })
  }

  revokeAll() {
    return this.run(() => this.save([]))
  }
}
