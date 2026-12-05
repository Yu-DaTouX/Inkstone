import { pick, uiLang } from '../shared/ui-lang'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { UtilityProcess } from 'electron'
import { createUtilityWorker, createWorkerRequests, type WorkerRequest } from './utility-worker'
import { runGitReadOp } from './git-read-ops'
import type { GitReadOp, GitReadReplies, GitReadRequestOf } from './git-read-ops'
import type { AuthorizeReadCwd } from './git-inspect'

const REQUEST_TIMEOUT_MS = 120_000
const FAILURES_BEFORE_PAUSE = 3
const PAUSE_MS = 60_000

class WorkerExitError extends Error {}
class WorkerTimeoutError extends WorkerExitError {}

interface Pending extends WorkerRequest<unknown> {
  authorize: AuthorizeReadCwd
}

const pending = createWorkerRequests<unknown, Pending>()
let failures = 0
let pausedUntil = 0

const exitedMessage = (): string => pick('Git 查询进程已退出', 'Git query process exited')

export function gitReadHostEnabled(): boolean {
  return process.env.YAN_GIT_READ_HOST !== '0' && Date.now() >= pausedUntil
}

function workerPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), 'git-read-worker.js')
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function post(proc: UtilityProcess, message: unknown): void {
  try {
    proc.postMessage(message)
  } catch {
  }
}

function answerAuthorize(proc: UtilityProcess, id: string, entry: Pending, ask: { key?: unknown; cwd?: unknown }): void {
  const key = String(ask.key ?? '')
  void Promise.resolve()
    .then(() => entry.authorize(String(ask.cwd ?? '')))
    .then(
      (value) => post(proc, { kind: 'authorized', id, key, value }),
      (error: unknown) => post(proc, { kind: 'authorized', id, key, failed: true, error: errorText(error) })
    )
}

function onMessage(proc: UtilityProcess, message: { id?: unknown; value?: unknown; failed?: unknown; error?: unknown; authorize?: unknown } | null): void {
  if (!message || typeof message.id !== 'string') return
  if (message.authorize && typeof message.authorize === 'object') {
    const entry = pending.get(message.id, proc)
    if (entry) answerAuthorize(proc, message.id, entry, message.authorize as { key?: unknown; cwd?: unknown })
    return
  }
  const entry = pending.take(message.id, proc)
  if (!entry) return
  if (message.failed === true) entry.fail(new Error(String(message.error ?? '')))
  else entry.settle(message.value)
  worker.armIdle()
}

const worker = createUtilityWorker({
  path: workerPath,
  serviceName: 'Inkstone git',
  exitedMessage,
  idleMs: 8_000,
  hasPending: pending.hasPending,
  onMessage,
  onExit: (proc) => pending.fail(proc, () => new WorkerExitError(exitedMessage()))
})

function requestFromWorker(proc: UtilityProcess, request: GitReadRequestOf<GitReadOp>, authorize: AuthorizeReadCwd): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const id = randomUUID()
    worker.cancelIdle()
    const timer = setTimeout(() => {
      if (!pending.take(id)) return
      reject(new WorkerTimeoutError(exitedMessage()))
      worker.stopIfCurrent(proc)
    }, REQUEST_TIMEOUT_MS)
    pending.add(id, { owner: proc, authorize, settle: resolve, fail: reject, detach: () => clearTimeout(timer) })
    try {
      proc.postMessage({ kind: 'read', id, request, env: { ...process.env }, lang: uiLang() })
    } catch (error) {
      pending.take(id)
      worker.armIdle()
      reject(new WorkerExitError(errorText(error)))
    }
  })
}

function noteFailure(): void {
  failures += 1
  if (failures < FAILURES_BEFORE_PAUSE) return
  failures = 0
  pausedUntil = Date.now() + PAUSE_MS
}

export async function runGitRead<K extends GitReadOp>(request: GitReadRequestOf<K>, authorize: AuthorizeReadCwd): Promise<GitReadReplies[K]> {
  if (!gitReadHostEnabled()) return runGitReadOp(request, authorize)
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let proc: UtilityProcess
    try {
      proc = await worker.ensure()
    } catch {
      noteFailure()
      break
    }
    try {
      const value = await requestFromWorker(proc, request, authorize)
      failures = 0
      return value as GitReadReplies[K]
    } catch (error) {
      if (!(error instanceof WorkerExitError)) throw error
      noteFailure()
      if (error instanceof WorkerTimeoutError || !gitReadHostEnabled()) break
    }
  }
  return runGitReadOp(request, authorize)
}

export function disposeGitReadHost(): void {
  worker.dispose()
  pending.fail(undefined, () => new Error(exitedMessage()))
}
