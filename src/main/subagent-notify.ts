import type { SubagentRun } from '../shared/ipc'
import { buildSubagentInterruptedNotice, buildSubagentNotice } from '../shared/subagent-notice'
import { slimNoticeRun, type SubagentNoticeStore } from './subagent-notice-store'

export const NOTICE_COALESCE_WINDOW_MS = 3_000
export const NOTICE_BATCH_MIN_WAIT_MS = 15_000
export const NOTICE_BATCH_MAX_WAIT_MS = 60_000
export const NOTICE_SIBLINGS_POLL_MS = 5_000
export const NOTICE_BUSY_POLL_MS = 3_000
const MAX_DELIVERY_ATTEMPTS = 5
export const NOTICE_MAX_UNDELIVERED_RUNS = 20
const READ_RESULTS_MAX = 200
const INTERRUPTED_KEY = 'interrupted:'
const SENT_KEY = 'interrupted-sent:'
const MAX_SENT_BATCHES = 20
/** 发送时超时或断连，说不准 pi 收没收下：这段时间内只看转录里有没有，不重发 */
export const NOTICE_UNKNOWN_GRACE_MS = 5 * 60_000

const readResults = new Map<string, number | undefined>()
const readListeners = new Set<(id: string, endedAt?: number) => void>()

export function markSubagentResultRead(id: string, endedAt?: number): void {
  readResults.delete(id)
  readResults.set(id, endedAt)
  while (readResults.size > READ_RESULTS_MAX) readResults.delete(readResults.keys().next().value as string)
  for (const listener of readListeners) listener(id, endedAt)
}

function resultAlreadyRead(run: SubagentRun): boolean {
  if (!readResults.has(run.id)) return false
  const readEndedAt = readResults.get(run.id)
  return readEndedAt === undefined || readEndedAt === run.endedAt
}

function takeUnread(runs: SubagentRun[]): SubagentRun[] {
  const unread = runs.filter((run) => !resultAlreadyRead(run))
  for (const run of runs) readResults.delete(run.id)
  return unread
}

export interface NoticeTarget {
  send(text: string, images: undefined, mode: 'followUp'): Promise<{ ok: boolean; error?: string }>
  getState?(): { isAgentRunning?: boolean; isStreaming?: boolean; taskId?: string } | null
  holdsNotices?(): boolean
  userRunActive?(): boolean
  steerIntoUserRun?(text: string): Promise<{ ok: boolean; idle?: boolean; error?: string }>
  noticeSeen?(text: string, since: number): boolean
}

function targetBusy(target: NoticeTarget): boolean {
  const state = target.getState?.()
  return state?.isAgentRunning === true || state?.isStreaming === true
}

export interface SubagentNotifierDeps {
  find(run: SubagentRun): NoticeTarget | null
  enabled(): boolean | Promise<boolean>
  runningSiblings?(run: SubagentRun): number | Promise<number>
  latest?(run: SubagentRun): SubagentRun | null | undefined | Promise<SubagentRun | null | undefined>
  now?(): number
  store?: SubagentNoticeStore
}

export type SubagentNotifier = ((run: SubagentRun) => void) & { retry(): void; hasPending(key: string): boolean }

export interface NoticeTargetLookup<T> {
  agentForSession(sessionId: string): T | null | undefined
  agentOf(runId: string): T | null | undefined
  runtimeOf(runId: string): { sessionId?: string; generation: number } | null | undefined
}

export function findNoticeTarget<T>(
  run: Pick<SubagentRun, 'parentSessionId' | 'parentRunId' | 'parentGeneration'>,
  lookup: NoticeTargetLookup<T>
): T | null {
  const sessionId = run.parentSessionId
  if (sessionId && !sessionId.startsWith('pending:')) return lookup.agentForSession(sessionId) ?? null
  const runId = run.parentRunId
  if (!runId || run.parentGeneration === undefined) return null
  if (sessionId && sessionId !== `pending:${runId}`) return null
  const runtime = lookup.runtimeOf(runId)
  if (!runtime || runtime.generation !== run.parentGeneration) return null
  return lookup.agentOf(runId) ?? null
}

// 未落盘的父会话会复用 runner ID；批次只按最后一条查找目标，不能混入其他代次。
function noticeBatchKey(run: SubagentRun): string | undefined {
  const key = run.parentSessionId || run.parentRunId
  if (!key || (run.parentSessionId && !run.parentSessionId.startsWith('pending:'))) return key
  return `${key}\0${run.parentGeneration ?? ''}`
}

function latestPerRun(runs: SubagentRun[]): SubagentRun[] {
  const latest = new Map<string, SubagentRun>()
  for (const run of runs) {
    const known = latest.get(run.id)
    if (!known || (run.endedAt ?? 0) >= (known.endedAt ?? 0)) {
      latest.delete(run.id)
      latest.set(run.id, run)
    }
  }
  return [...latest.values()]
}

function buildNotice(all: SubagentRun[]): string {
  const runs = latestPerRun(all)
  if (runs.length === 1) return buildSubagentNotice(runs[0])
  const bodies = runs.map((run) => {
    const text = buildSubagentNotice(run)
    const match = /^<subagent-notification id="[^"]+" status="[^"]+">\n([\s\S]*)\n<\/subagent-notification>$/.exec(text)
    return match ? match[1] : text
  })
  const ids = runs.map((run) => run.id).join(',')
  const status = runs.some((run) => run.status === 'error') ? 'error' : 'done'
  return `<subagent-notification id="${ids}" status="${status}">\n${bodies.join('\n\n')}\n</subagent-notification>`
}

interface PendingBatch {
  runs: SubagentRun[]
  timer: ReturnType<typeof setTimeout>
  deadlineAt: number
  pollTimer?: ReturnType<typeof setTimeout>
}

function interruptedOnExit(run: SubagentRun): boolean {
  return run.status === 'cancelled' && run.endReason === 'interrupted'
}

function awaitsReview(run: SubagentRun): boolean {
  return run.review === 'pending' || run.review === 'conflict'
}

function retainedWorktree(run: SubagentRun): boolean {
  return !!run.worktreeNeedsReview && awaitsReview(run)
}

interface UnknownBatch {
  key: string
  runs: SubagentRun[]
  text: string
  at: number
}

interface SentBatch {
  key: string
  runs: SubagentRun[]
  restored: boolean
}

function sentSince(runs: SubagentRun[]): number {
  return runs.reduce((latest, run) => Math.max(latest, typeof run.endedAt === 'number' && Number.isFinite(run.endedAt) ? run.endedAt : 0), 0)
}

function unref(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) timer.unref()
}

function batchWaitMs(run: SubagentRun): number {
  const duration =
    typeof run.endedAt === 'number' && Number.isFinite(run.endedAt) && run.endedAt > run.startedAt
      ? run.endedAt - run.startedAt
      : 0
  return Math.min(NOTICE_BATCH_MAX_WAIT_MS, Math.max(NOTICE_BATCH_MIN_WAIT_MS, Math.floor(duration / 2)))
}

export function createSubagentNotifier(deps: SubagentNotifierDeps): SubagentNotifier {
  const pending = new Map<string, PendingBatch>()
  const undelivered = new Map<string, SubagentRun[]>()
  const failedAttempts = new Map<string, number>()
  const deciding = new Map<string, number>()
  let sent: SentBatch[] = []
  let unknown: UnknownBatch[] = []
  let retrying = false
  let restored = !deps.store
  const persist = (): void => {
    if (!deps.store || !restore()) return
    const state: Record<string, SubagentRun[]> = {}
    for (const [key, runs] of undelivered) state[key] = runs.map(slimNoticeRun)
    sent.forEach((batch, index) => {
      state[`${SENT_KEY}${index}:${batch.key.slice(INTERRUPTED_KEY.length)}`] = batch.runs.map(slimNoticeRun)
    })
    try {
      deps.store.save(state)
    } catch {
    }
  }
  const restore = (): boolean => {
    if (!deps.store || restored) return true
    try {
      for (const [key, runs] of Object.entries(deps.store.load())) {
        if (!runs.length) continue
        if (!key.startsWith(SENT_KEY)) {
          // runner 和代次只在本进程内有效，重启后可能同时重号。
          const bound = runs.filter(run => run.parentSessionId && !run.parentSessionId.startsWith('pending:'))
          if (bound.length) undelivered.set(key, latestPerRun([...bound, ...(undelivered.get(key) ?? [])]))
          continue
        }
        const rest = key.slice(SENT_KEY.length)
        const sessionId = rest.slice(rest.indexOf(':') + 1)
        if (rest.includes(':') && sessionId) sent.push({ key: `${INTERRUPTED_KEY}${sessionId}`, runs, restored: true })
      }
      restored = true
      return true
    } catch {
      return false
    }
  }
  if (deps.store) {
    restore()
    readListeners.add((id, endedAt) => {
      let changed = false
      for (const [key, runs] of [...undelivered]) {
        const kept = runs.filter((run) => !(run.id === id && (endedAt === undefined || run.endedAt === endedAt)))
        if (kept.length === runs.length) continue
        changed = true
        if (kept.length) undelivered.set(key, kept)
        else undelivered.delete(key)
      }
      if (changed) persist()
    })
  }
  const now = (): number => deps.now?.() ?? Date.now()

  const siblingsOf = async (run: SubagentRun): Promise<number> => {
    if (!deps.runningSiblings) return 0
    try {
      return await deps.runningSiblings(run)
    } catch {
      return 0
    }
  }

  const stopPoll = (batch: PendingBatch): void => {
    if (batch.pollTimer) clearTimeout(batch.pollTimer)
    batch.pollTimer = undefined
  }

  const deliver = async (key: string, target: NoticeTarget, runs: SubagentRun[]): Promise<boolean> => {
    const text = buildNotice(runs)
    const at = now()
    try {
      return (await target.send(text, undefined, 'followUp')).ok
    } catch {
      if (target.noticeSeen) {
        unknown.push({ key, runs, text, at })
        unref(setTimeout(retry, NOTICE_UNKNOWN_GRACE_MS + 1000))
      }
      return false
    }
  }

  /** 去掉其实已经送到的；还说不准时返回 null，先别发 */
  const unconfirmed = (key: string, target: NoticeTarget, runs: SubagentRun[]): SubagentRun[] | null => {
    let left = runs
    let waiting = false
    unknown = unknown.filter((batch) => {
      if (batch.key !== key) return true
      let seen = false
      try {
        seen = target.noticeSeen?.(batch.text, batch.at) === true
      } catch {
      }
      if (seen) left = left.filter((run) => !batch.runs.some((old) => old.id === run.id && old.endedAt === run.endedAt))
      const undecided = !seen && now() - batch.at < NOTICE_UNKNOWN_GRACE_MS
      waiting ||= undecided
      return undecided
    })
    return waiting ? null : left
  }

  const runStamp = (run: SubagentRun): number =>
    typeof run.endedAt === 'number' && Number.isFinite(run.endedAt)
      ? run.endedAt
      : Number.isFinite(run.startedAt)
        ? run.startedAt
        : 0

  const runIds = (runs: SubagentRun[]): string => runs.map((run) => run.id).join(',')

  const trimUndelivered = (): void => {
    const all: SubagentRun[] = []
    for (const runs of undelivered.values()) all.push(...runs)
    const excess = all.length - NOTICE_MAX_UNDELIVERED_RUNS
    if (excess <= 0) return
    const dropped = new Set([...all].sort((a, b) => runStamp(a) - runStamp(b)).slice(0, excess))
    for (const [key, runs] of [...undelivered]) {
      const kept = runs.filter((run) => !dropped.has(run))
      if (kept.length > 0) undelivered.set(key, kept)
      else {
        undelivered.delete(key)
        failedAttempts.delete(key)
      }
    }
    persist()
    console.warn(
      `[subagent-notify] 未投递通知超过 ${NOTICE_MAX_UNDELIVERED_RUNS} 条上限，丢弃最旧的 ${dropped.size} 条：${runIds([...dropped])}`
    )
  }

  const keepUndelivered = (key: string, runs: SubagentRun[]): void => {
    const attempts = (failedAttempts.get(key) ?? 0) + 1
    if (attempts >= MAX_DELIVERY_ATTEMPTS) {
      failedAttempts.delete(key)
      console.warn(`[subagent-notify] 连续投递失败 ${attempts} 次，放弃 ${runs.length} 条通知（父会话 ${key}）：${runIds(runs)}`)
      persist()
      return
    }
    failedAttempts.set(key, attempts)
    undelivered.set(key, [...runs, ...(undelivered.get(key) ?? [])])
    trimUndelivered()
    persist()
  }

  const flush = (key: string): void => {
    const batch = pending.get(key)
    if (!batch) return
    pending.delete(key)
    clearTimeout(batch.timer)
    stopPoll(batch)
    void (async () => {
      if (!(await deps.enabled())) return
      const runs = latestPerRun(takeUnread([...(undelivered.get(key) ?? []), ...batch.runs]))
      undelivered.delete(key)
      if (runs.length === 0) {
        persist()
        return
      }
      const target = deps.find(runs[runs.length - 1])
      if (!target || target.holdsNotices?.()) {
        undelivered.set(key, runs)
        trimUndelivered()
        persist()
        return
      }
      if (targetBusy(target)) {
        const retained = runs.filter(retainedWorktree)
        if (retained.length) {
          undelivered.set(key, retained)
          trimUndelivered()
          persist()
        }
        holdUntilIdle(key, runs)
        return
      }
      const fresh = unconfirmed(key, target, runs)
      if (!fresh) {
        undelivered.set(key, runs)
        persist()
        return
      }
      // 先把「已取出待发」落盘再发：发出后进程退出也不会在下次启动时补发同一条
      persist()
      if (!fresh.length || await deliver(key, target, fresh)) {
        failedAttempts.delete(key)
        persist()
      } else keepUndelivered(key, fresh)
    })().catch(() => undefined)
  }

  const holdUntilIdle = (key: string, runs: SubagentRun[]): void => {
    const open = pending.get(key)
    if (open) {
      open.runs.unshift(...runs)
      return
    }
    const batch: PendingBatch = { runs, timer: undefined as unknown as ReturnType<typeof setTimeout>, deadlineAt: now() + NOTICE_BUSY_POLL_MS }
    pending.set(key, batch)
    rearm(key, batch, NOTICE_BUSY_POLL_MS)
  }

  const holdInterrupted = (run: SubagentRun): void => {
    const sessionId = run.parentSessionId
    if (!sessionId || sessionId.startsWith('pending:')) return
    const key = `${INTERRUPTED_KEY}${sessionId}`
    undelivered.set(key, [...(undelivered.get(key) ?? []).filter((held) => held.id !== run.id), slimNoticeRun(run)])
    trimUndelivered()
    persist()
  }

  const stillInterrupted = async (runs: SubagentRun[]): Promise<SubagentRun[]> => {
    if (!deps.latest) return runs
    const kept: SubagentRun[] = []
    for (const run of runs) {
      const latest = await Promise.resolve(deps.latest(run)).catch(() => null)
      if (latest && interruptedOnExit(latest) && latest.endedAt === run.endedAt && (latest.resumable?.ok !== false || retainedWorktree(latest))) kept.push(latest)
    }
    return kept
  }

  const deliverInterrupted = async (key: string, held: SubagentRun[]): Promise<void> => {
    const target = deps.find(held[held.length - 1])
    if (!target?.steerIntoUserRun || target.holdsNotices?.() || !target.userRunActive?.()) return
    undelivered.delete(key)
    const runs = await stillInterrupted(takeUnread(held))
    if (runs.length === 0) {
      failedAttempts.delete(key)
      persist()
      return
    }
    let result: { ok: boolean; idle?: boolean } = { ok: false }
    try {
      result = await target.steerIntoUserRun(buildSubagentInterruptedNotice(runs))
    } catch {
    }
    if (result.ok) {
      failedAttempts.delete(key)
      if (target.noticeSeen) {
        sent.push({ key, runs, restored: false })
        if (sent.length > MAX_SENT_BATCHES) sent = sent.slice(-MAX_SENT_BATCHES)
      }
      persist()
    } else if (result.idle) {
      undelivered.set(key, [...runs, ...(undelivered.get(key) ?? [])])
      persist()
    } else keepUndelivered(key, runs)
  }

  const confirmSent = (): void => {
    if (sent.length === 0) return
    const kept: SentBatch[] = []
    let changed = false
    for (const batch of sent) {
      const target = deps.find(batch.runs[batch.runs.length - 1])
      if (!target) {
        kept.push(batch)
        continue
      }
      let seen = !target.noticeSeen
      try {
        seen ||= target.noticeSeen!(buildSubagentInterruptedNotice(batch.runs), sentSince(batch.runs))
      } catch {
      }
      if (seen) {
        changed = true
        continue
      }
      if (batch.restored && target.userRunActive?.()) {
        changed = true
        const known = new Set((undelivered.get(batch.key) ?? []).map((run) => run.id))
        undelivered.set(batch.key, [...batch.runs.filter((run) => !known.has(run.id)), ...(undelivered.get(batch.key) ?? [])])
        continue
      }
      kept.push(batch)
    }
    if (!changed) return
    sent = kept
    trimUndelivered()
    persist()
  }

  const retry = (): void => {
    if (retrying || !restore() || (undelivered.size === 0 && sent.length === 0)) return
    retrying = true
    void (async () => {
      if (!(await deps.enabled())) {
        undelivered.clear()
        sent = []
        persist()
        return
      }
      confirmSent()
      for (const key of [...undelivered.keys()]) {
        const held = undelivered.get(key)
        if (!held || pending.has(key)) continue
        if (key.startsWith(INTERRUPTED_KEY)) {
          await deliverInterrupted(key, held)
          continue
        }
        const target = deps.find(held[held.length - 1])
        if (!target || target.holdsNotices?.() || targetBusy(target)) continue
        const fresh = unconfirmed(key, target, held)
        if (!fresh) continue
        undelivered.delete(key)
        const runs = takeUnread(fresh)
        persist()
        if (runs.length === 0) {
          if (fresh.length !== held.length) failedAttempts.delete(key)
          continue
        }
        if (await deliver(key, target, runs)) {
          failedAttempts.delete(key)
          persist()
        } else keepUndelivered(key, runs)
      }
    })().catch(() => undefined).finally(() => {
      retrying = false
    })
  }

  const rearm = (key: string, batch: PendingBatch, delay: number): void => {
    clearTimeout(batch.timer)
    batch.deadlineAt = now() + delay
    batch.timer = setTimeout(() => flush(key), delay)
    unref(batch.timer)
  }

  const shorten = (key: string, batch: PendingBatch): void => {
    const target = now() + NOTICE_COALESCE_WINDOW_MS
    if (batch.deadlineAt <= target) return
    stopPoll(batch)
    rearm(key, batch, NOTICE_COALESCE_WINDOW_MS)
  }

  const startPoll = (key: string): void => {
    const tick = (): void => {
      const batch = pending.get(key)
      if (!batch) return
      void (async () => {
        const siblings = await siblingsOf(batch.runs[0])
        const live = pending.get(key)
        if (!live || live !== batch) return
        if (siblings <= 0) {
          shorten(key, live)
          return
        }
        live.pollTimer = setTimeout(tick, NOTICE_SIBLINGS_POLL_MS)
        unref(live.pollTimer)
      })().catch(() => undefined)
    }
    const batch = pending.get(key)
    if (!batch) return
    batch.pollTimer = setTimeout(tick, NOTICE_SIBLINGS_POLL_MS)
    unref(batch.pollTimer)
  }

  const notify = (run: SubagentRun): void => {
    if (run.status !== 'done' && run.status !== 'error' && run.status !== 'cancelled') return
    if (interruptedOnExit(run)) holdInterrupted(run)
    const key = noticeBatchKey(run)
    if (!key) return
    deciding.set(key, (deciding.get(key) ?? 0) + 1)
    void (async () => {
      if (!(await deps.enabled())) return
      const interrupted = interruptedOnExit(run)
      const retained = retainedWorktree(run)
      const siblings = retained ? 0 : await siblingsOf(run)
      const open = pending.get(key)

      if (run.status === 'cancelled' && (interrupted || !retained)) {
        if (open && siblings <= 0) shorten(key, open)
        return
      }

      if (retained) {
        undelivered.set(key, latestPerRun([...(undelivered.get(key) ?? []), slimNoticeRun(run)]))
        trimUndelivered()
        persist()
      }
      const urgent = run.status === 'error' || awaitsReview(run)
      if (open) {
        open.runs.push(run)
        if (urgent || siblings <= 0) shorten(key, open)
        return
      }

      const short = urgent || siblings <= 0
      const delay = short ? NOTICE_COALESCE_WINDOW_MS : batchWaitMs(run)
      const batch: PendingBatch = { runs: [run], timer: undefined as unknown as ReturnType<typeof setTimeout>, deadlineAt: now() + delay }
      pending.set(key, batch)
      rearm(key, batch, delay)
      if (!short) startPoll(key)
    })().catch(() => undefined).finally(() => {
      const left = (deciding.get(key) ?? 1) - 1
      if (left > 0) deciding.set(key, left)
      else deciding.delete(key)
    })
  }

  const hasPending = (key: string): boolean => pending.has(key) || deciding.has(key) ||
    [...pending.keys(), ...deciding.keys()].some(batch => batch.startsWith(`${key}\0`))
  return Object.assign(notify, { retry, hasPending })
}
