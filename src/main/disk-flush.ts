import { open } from 'node:fs/promises'
import { pick } from '../shared/ui-lang'
import { logMainEvent } from './main-log'

const FLUSH_DELAY_MS = 1_000
// 只读文件、临时占用和已删除的文件刷不了属正常，不记日志
const EXPECTED_CODES = new Set(['ENOENT', 'ENOTDIR', 'EISDIR', 'EPERM', 'EACCES', 'EBUSY'])

/** fsync 作用于文件而不是句柄，pi 子进程写进系统缓存的内容也会一并落盘 */
export async function syncFile(file: string): Promise<void> {
  // Windows 的 FlushFileBuffers 要求句柄可写
  const handle = await open(file, 'r+')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

export interface DiskFlusherOptions {
  delayMs?: number
  sync?: (file: string) => Promise<void>
  onError?: (error: unknown) => void
}

/**
 * 断电时系统缓存里的内容会丢（NTFS 上表现为长度还在、内容全是 NUL）。
 * 首次 touch 后 delayMs 内必刷，后续 touch 不推迟：持续输出的长任务也有上限。
 * 逐个刷：慢盘上并行 fsync 会占满 libuv 线程池，拖住主进程其他读写。
 */
export class DiskFlusher {
  private dirty = new Set<string>()
  private timer: NodeJS.Timeout | undefined
  private flushing?: Promise<void>
  private readonly delayMs: number
  private readonly sync: (file: string) => Promise<void>
  private readonly onError: (error: unknown) => void

  constructor(options: DiskFlusherOptions = {}) {
    this.delayMs = options.delayMs ?? FLUSH_DELAY_MS
    this.sync = options.sync ?? syncFile
    this.onError = options.onError ?? (() => undefined)
  }

  touch(file: string | undefined): void {
    if (!file) return
    this.dirty.add(file)
    this.arm()
  }

  private arm(): void {
    if (this.timer || this.flushing || !this.dirty.size) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.flush().catch(() => undefined)
    }, this.delayMs)
    this.timer.unref()
  }

  async drain(): Promise<void> {
    let failure: unknown
    while (this.flushing || this.dirty.size) {
      if (this.timer) clearTimeout(this.timer)
      this.timer = undefined
      try {
        await (this.flushing ?? this.flush())
      } catch (error) {
        failure ??= error
      }
    }
    if (failure) throw failure
  }

  private flush(): Promise<void> {
    const files = this.dirty
    this.dirty = new Set()
    this.flushing = this.syncBatch(files).finally(() => {
      this.flushing = undefined
      this.arm()
    })
    return this.flushing
  }

  private async syncBatch(files: Set<string>): Promise<void> {
    let failure: unknown
    for (const file of files) {
      try {
        await this.sync(file)
      } catch (error) {
        if (EXPECTED_CODES.has((error as NodeJS.ErrnoException)?.code ?? '')) continue
        failure ??= error
        this.onError(error)
      }
    }
    if (failure) throw failure
  }
}

let reported = false

export const diskFlush = new DiskFlusher({
  onError: (error) => {
    if (reported) return
    reported = true
    const detail = error instanceof Error ? error.message : String(error)
    logMainEvent('disk-flush', pick(`会话或文件刷盘失败，断电时可能丢失最近内容：${detail}`, `Could not flush sessions or files to disk; recent content may be lost on power failure: ${detail}`), 'warn')
  }
})

/** 这些事件之后 pi 会往会话文件追加记录 */
const SESSION_WRITE_EVENTS = new Set(['message_end', 'tool_execution_end', 'turn_end', 'agent_end', 'agent_settled', 'compaction_end'])

export function writesSession(type: string): boolean {
  return SESSION_WRITE_EVENTS.has(type)
}
