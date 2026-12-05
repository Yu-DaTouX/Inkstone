import { pick } from '../shared/ui-lang'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { UtilityProcess } from 'electron'
import { createUtilityWorker, createWorkerRequests } from './utility-worker'
import type { UsageRange, UsageStatsView } from '../shared/usage-stats'
import { readUsageStats } from './usage-stats'

type UsageReply = UsageStatsView & { userName: string }

const FALLBACK_MIN_INTERVAL_MS = 15_000

class WorkerExitError extends Error {}

const pending = createWorkerRequests<UsageReply>()
const lastGood = new Map<UsageRange, UsageReply>()
const fallbackFlights = new Map<UsageRange, Promise<UsageReply>>()
const fallbackFinishedAt = new Map<UsageRange, number>()

function workerPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), 'usage-stats-worker.js')
}

const exitedMessage = (): string => pick('用量统计进程已退出', 'Usage stats process exited')

const worker = createUtilityWorker({
  path: workerPath,
  serviceName: 'Inkstone usage stats',
  exitedMessage,
  idleMs: 5_000,
  hasPending: pending.hasPending,
  onMessage(_proc, message: { id?: unknown; value?: unknown; error?: unknown } | null) {
    if (!message) return
    const entry = pending.take(message.id)
    if (!entry) return
    if (typeof message.error === 'string' && message.error) entry.fail(new Error(message.error))
    else entry.settle(message.value as UsageReply)
    worker.armIdle()
  },
  onExit(proc) {
    pending.fail(proc, () => new WorkerExitError(exitedMessage()))
  }
})

function requestFromWorker(proc: UtilityProcess, range: UsageRange): Promise<UsageReply> {
  return new Promise<UsageReply>((resolve, reject) => {
    const id = randomUUID()
    worker.cancelIdle()
    pending.add(id, { owner: proc, settle: resolve, fail: reject })
    try {
      proc.postMessage({ id, range })
    } catch (error) {
      pending.take(id)
      worker.armIdle()
      reject(new WorkerExitError(error instanceof Error ? error.message : String(error)))
    }
  })
}

function scanInMainProcess(range: UsageRange): Promise<UsageReply> {
  const flight = fallbackFlights.get(range)
  if (flight) return flight
  const recent = lastGood.get(range)
  const finished = fallbackFinishedAt.get(range)
  if (recent && finished !== undefined && Date.now() - finished < FALLBACK_MIN_INTERVAL_MS) return Promise.resolve(recent)
  const task = readUsageStats(range)
    .then((value) => {
      lastGood.set(range, value)
      return value
    })
    .finally(() => {
      fallbackFinishedAt.set(range, Date.now())
      if (fallbackFlights.get(range) === task) fallbackFlights.delete(range)
    })
  fallbackFlights.set(range, task)
  return task
}

export async function readUsageStatsOffThread(range: UsageRange): Promise<UsageReply> {
  let lastError: unknown
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let proc: UtilityProcess
    try {
      proc = await worker.ensure()
    } catch {
      return scanInMainProcess(range)
    }
    try {
      const value = await requestFromWorker(proc, range)
      lastGood.set(range, value)
      return value
    } catch (error) {
      lastError = error
      if (!(error instanceof WorkerExitError)) break
    }
  }
  const previous = lastGood.get(range)
  if (previous) return previous
  throw lastError
}

export function disposeUsageStatsWorker(): void {
  worker.dispose()
  pending.fail(undefined, () => new Error(exitedMessage()))
}
