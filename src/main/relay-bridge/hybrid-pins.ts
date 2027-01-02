import { createHash } from 'node:crypto'
import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// 只保存按完整主机公钥区分的单向能力标记，不保存会话密钥；多进程同时首次连接也不能覆盖已有记录。
export function hybridPins(root: string) {
  const dir = join(root, 'hybrid-hosts')
  const path = (host: string): string => join(dir, createHash('sha256').update(host).digest('hex'))
  const has = (host: string): boolean => !!statSync(path(host), { throwIfNoEntry: false })
  return {
    has,
    add(host: string): void {
      if (has(host)) return
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      try { writeFileSync(path(host), '1', { flag: 'wx', mode: 0o600 }) } catch (error) {
        if (!has(host)) throw error
      }
    }
  }
}
