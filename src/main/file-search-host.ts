import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { UtilityProcess } from 'electron'
import type { GrepJob, GrepPage, NameJob, NamePage } from './file-search-index'
import { createUtilityWorker, createWorkerRequests } from './utility-worker'

export type FileSearchJob = ({ kind: 'name' } & NameJob) | ({ kind: 'grep' } & GrepJob)

export interface FileSearchReply {
  name: NamePage
  grep: GrepPage
}

const pending = createWorkerRequests<unknown>()
const EXITED = '搜索进程已退出'

function workerPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), 'file-search-worker.js')
}

function failPending(owner?: UtilityProcess): void {
  pending.fail(owner, () => new Error(EXITED))
}

function onMessage(proc: UtilityProcess, message: { id?: unknown; value?: unknown; error?: unknown } | null): void {
  if (!message) return
  const entry = pending.take(message.id, proc)
  if (!entry) return
  if (typeof message.error === 'string' && message.error) entry.fail(new Error(message.error))
  else entry.settle(message.value)
  worker.armIdle()
}

const worker = createUtilityWorker({
  path: workerPath,
  serviceName: 'Inkstone file search',
  exitedMessage: () => EXITED,
  idleMs: 10_000,
  hasPending: pending.hasPending,
  onMessage,
  onExit: failPending
})

export async function runFileSearchJob<K extends keyof FileSearchReply>(
  job: FileSearchJob & { kind: K },
  signal: AbortSignal
): Promise<FileSearchReply[K]> {
  const proc = await worker.ensure()
  worker.cancelIdle()
  return new Promise<FileSearchReply[K]>((resolve, reject) => {
    const id = randomUUID()
    const onAbort = (): void => {
      pending.take(id)
      const reason = String(signal.reason ?? 'aborted')
      // 文件名任务超时只放弃等待，让 worker 继续把索引建完；grep 无法中途取消，仍需重启
      if (reason === 'disposed' || (reason === 'timeout' && job.kind === 'grep')) {
        worker.stopIfCurrent(proc)
        failPending(proc)
      } else {
        worker.armIdle()
      }
      reject(new Error(reason))
    }
    if (signal.aborted) {
      onAbort()
      return
    }
    if (!worker.isCurrent(proc)) {
      reject(new Error(EXITED))
      return
    }
    const detach = () => signal.removeEventListener('abort', onAbort)
    pending.add(id, {
      owner: proc,
      settle: (value) => resolve(value as FileSearchReply[K]),
      fail: reject,
      detach
    })
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      proc.postMessage({ ...job, id })
    } catch (error) {
      pending.take(id)
      worker.armIdle()
      reject(error)
    }
  })
}

export function disposeFileSearch(): void {
  worker.dispose()
  failPending()
}
