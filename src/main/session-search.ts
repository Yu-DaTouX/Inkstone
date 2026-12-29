import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { UtilityProcess } from 'electron'
import type { SessionSearchResult } from '../shared/ipc'
import { pick } from '../shared/ui-lang'
import { YAN_DIR } from './paths'
import type { YearRecap } from '../shared/year-recap'
import type { IndexedUserUtterance, SessionIndex, SessionIndexJob, SessionMessageSearchOptions, SessionMessageSearchResult, YearIndexMaterial } from './session-index'
import type { SessionIndexRequest } from './session-index-worker'
import { SESSIONS_DIR } from './sessions'
import { createUtilityWorker, createWorkerRequests } from './utility-worker'

const WORKER_IDLE_MS = 10_000

class WorkerExitError extends Error {}

const target = { sessionsDir: SESSIONS_DIR, indexFile: join(YAN_DIR, 'session-index.db') }
const exitedMessage = (): string => pick('会话检索进程已退出', 'Session search process exited')
const pending = createWorkerRequests<unknown>()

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
    else entry.settle(message?.value)
    worker.armIdle()
  },
  onExit(proc) {
    pending.fail(proc, () => new WorkerExitError(exitedMessage()))
  }
})

function requestFromWorker(proc: UtilityProcess, job: SessionIndexJob): Promise<unknown> {
  return new Promise((settle, fail) => {
    const id = randomUUID()
    worker.cancelIdle()
    pending.add(id, { owner: proc, settle, fail })
    try {
      proc.postMessage({ id, ...target, job } satisfies SessionIndexRequest)
    } catch (error) {
      pending.take(id)
      worker.armIdle()
      fail(new WorkerExitError(error instanceof Error ? error.message : String(error)))
    }
  })
}

let local: SessionIndex | null = null

async function runInMainProcess(job: SessionIndexJob): Promise<unknown> {
  const { createSessionIndex, runSessionIndexJob } = await import('./session-index')
  local ??= createSessionIndex(target)
  return runSessionIndexJob(local, job)
}

async function run(job: SessionIndexJob): Promise<unknown> {
  for (let attempt = 0; ; attempt += 1) {
    let proc: UtilityProcess
    try {
      proc = await worker.ensure()
    } catch {
      return runInMainProcess(job)
    }
    try {
      return await requestFromWorker(proc, job)
    } catch (error) {
      if (attempt > 0 || !(error instanceof WorkerExitError)) throw error
    }
  }
}

let searchSerial = 0
const latestSearchOf = new Map<string, number>()

export async function searchSessionText(query: string, limit = 30, requester?: string): Promise<SessionSearchResult> {
  const serial = ++searchSerial
  if (requester !== undefined) latestSearchOf.set(requester, serial)
  const result = (await run({ kind: 'search', query, limit })) as SessionSearchResult
  const superseded = requester !== undefined && latestSearchOf.get(requester) !== serial
  return superseded ? { hits: [], indexed: result.indexed, total: result.total } : result
}

export function yearRecap(year: number): Promise<YearRecap | null> {
  return run({ kind: 'recap', year }) as Promise<YearRecap | null>
}

export function yearIndexMaterial(year: number): Promise<YearIndexMaterial | null> {
  return run({ kind: 'material', year }) as Promise<YearIndexMaterial | null>
}

export function searchSessionMessages(options: SessionMessageSearchOptions): Promise<SessionMessageSearchResult> {
  return run({ kind: 'search-messages', options }) as Promise<SessionMessageSearchResult>
}

export function recentUserMessages(since: number, limit?: number): Promise<IndexedUserUtterance[]> {
  return run({ kind: 'user-messages', since, ...(limit !== undefined ? { limit } : {}) }) as Promise<IndexedUserUtterance[]>
}

export function disposeSessionSearch(): void {
  worker.dispose()
  pending.fail(undefined, () => new Error(exitedMessage()))
  local?.close()
  local = null
}
