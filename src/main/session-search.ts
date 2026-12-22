import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { UtilityProcess } from 'electron'
import type { SessionSearchResult } from '../shared/ipc'
import { pick } from '../shared/ui-lang'
import { YAN_DIR } from './paths'
import type { SessionIndex } from './session-index'
import type { SessionIndexRequest } from './session-index-worker'
import { SESSIONS_DIR } from './sessions'
import { createUtilityWorker, createWorkerRequests } from './utility-worker'

const WARM_DELAY_MS = 4000
const WORKER_IDLE_MS = 30_000

class WorkerExitError extends Error {}

const target = { sessionsDir: SESSIONS_DIR, indexFile: join(YAN_DIR, 'session-index.db') }
const exitedMessage = (): string => pick('会话检索进程已退出', 'Session search process exited')
const pending = createWorkerRequests<SessionSearchResult | undefined>()

const worker = createUtilityWorker({
  path: () => join(dirname(fileURLToPath(import.meta.url)), 'session-index-worker.js'),
  serviceName: 'Inkstone session search',
  exitedMessage,
  idleMs: WORKER_IDLE_MS,
  hasPending: pending.hasPending,
  onMessage(_proc, message: { id?: unknown; value?: unknown; error?: unknown } | null) {
    const entry = pending.take(message?.id)
    if (!entry) return
    if (typeof message?.error === 'string' && message.error) entry.fail(new Error(message.error))
    else entry.settle(message?.value as SessionSearchResult | undefined)
    worker.armIdle()
  },
  onExit(proc) {
    pending.fail(proc, () => new WorkerExitError(exitedMessage()))
  }
})

function requestFromWorker(proc: UtilityProcess, query: string | null, limit: number): Promise<SessionSearchResult | undefined> {
  return new Promise((settle, fail) => {
    const id = randomUUID()
    worker.cancelIdle()
    pending.add(id, { owner: proc, settle, fail })
    try {
      proc.postMessage({ id, ...target, query, limit } satisfies SessionIndexRequest)
    } catch (error) {
      pending.take(id)
      worker.armIdle()
      fail(new WorkerExitError(error instanceof Error ? error.message : String(error)))
    }
  })
}

let local: Promise<SessionIndex> | null = null

async function runInMainProcess(query: string | null, limit: number): Promise<SessionSearchResult | undefined> {
  local ??= import('./session-index').then(({ createSessionIndex }) => createSessionIndex(target))
  const index = await local
  if (query !== null) return index.search(query, limit)
  await index.refresh()
}

async function run(query: string | null, limit: number): Promise<SessionSearchResult | undefined> {
  for (let attempt = 0; ; attempt += 1) {
    let proc: UtilityProcess
    try {
      proc = await worker.ensure()
    } catch {
      return runInMainProcess(query, limit)
    }
    try {
      return await requestFromWorker(proc, query, limit)
    } catch (error) {
      if (attempt > 0 || !(error instanceof WorkerExitError)) throw error
    }
  }
}

let warmed = false
export function warmSessionSearch(): void {
  if (warmed) return
  warmed = true
  setTimeout(() => void run(null, 0).catch(() => undefined), WARM_DELAY_MS).unref?.()
}

let searchSerial = 0
const latestSearchOf = new Map<string, number>()

export async function searchSessionText(query: string, limit = 30, requester?: string): Promise<SessionSearchResult> {
  const serial = ++searchSerial
  if (requester !== undefined) latestSearchOf.set(requester, serial)
  const result = await run(query, limit)
  const superseded = requester !== undefined && latestSearchOf.get(requester) !== serial
  return result && !superseded ? result : { hits: [], indexed: result?.indexed ?? 0, total: result?.total ?? 0 }
}

export async function disposeSessionSearch(): Promise<void> {
  worker.dispose()
  pending.fail(undefined, () => new Error(exitedMessage()))
  const index = await local
  local = null
  index?.close()
}
