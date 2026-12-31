import { mkdir, open, readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { atomicWriteFile } from './atomic-write'
import { YAN_DIR } from './paths'
import { isSafeSessionId } from './session-id'
import {
  applyTaskRequest,
  emptyTaskPlan,
  parseTaskPlanLogLine,
  planStateOf,
  readTaskPlanEntry,
  serializeTaskPlanLogRecord,
  toTaskPlanEntryData,
  type TaskChange,
  type TaskErrorCode,
  type TaskPlanLogRecord,
  type TaskPlanRequest,
  type TaskPlanState
} from '../shared/task-plan'

export const TASK_PLAN_DIRNAME = 'task-plans'

export function taskPlanDir(dir?: string): string {
  return dir ?? join(YAN_DIR, TASK_PLAN_DIRNAME)
}

export function taskPlanLogPath(sessionId: string, dir?: string): string {
  if (!isSafeSessionId(sessionId)) {
    throw new TaskPlanStoreError('bad_session_id', `会话 id 不合法，不能作为任务日志文件名：${sessionId}`)
  }
  return join(taskPlanDir(dir), `${sessionId}.jsonl`)
}

export class TaskPlanStoreError extends Error {
  constructor(
    readonly code: 'bad_session_id' | 'read_failed' | 'write_failed',
    message: string
  ) {
    super(message)
    this.name = 'TaskPlanStoreError'
  }
}

export interface TaskPlanStoreOptions {
  dir?: string
}

export async function readTaskPlanLog(
  sessionId: string,
  opts: TaskPlanStoreOptions = {}
): Promise<TaskPlanLogRecord[]> {
  const path = taskPlanLogPath(sessionId, opts.dir)
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return []
    throw new TaskPlanStoreError('read_failed', `任务日志读不了：${describe(err)}`)
  }
  const out: TaskPlanLogRecord[] = []
  for (const line of text.split('\n')) {
    const record = parseTaskPlanLogLine(line)
    if (!record) continue
    const prev = out.at(-1)?.data
    // 旧版没有范围字段。只接续相邻修订中同序同文、仅一项勾选变化的快照。
    if (prev?.scope && record.data.scope === undefined && record.data.revision === prev.revision + 1) {
      const before = readTaskPlanEntry(prev)!
      const after = readTaskPlanEntry(record.data)!
      const changed = after.todos.filter((item, i) => item.done !== before.todos[i]?.done)
      if (before.todos.length === after.todos.length && changed.length === 1 &&
          changed[0].status === (changed[0].done ? 'done' : 'pending') &&
          after.todos.every((item, i) => item.text === before.todos[i].text &&
            (item.done !== before.todos[i].done || item.status === before.todos[i].status))) {
        record.data.scope = before.scope
      }
    }
    out.push(record)
  }
  return out
}

export async function currentTaskPlan(
  sessionId: string,
  opts: TaskPlanStoreOptions = {}
): Promise<{ state: TaskPlanState; record: TaskPlanLogRecord | null }> {
  const records = await readTaskPlanLog(sessionId, opts)
  const last = records[records.length - 1]
  if (!last) return { state: emptyTaskPlan(), record: null }
  const stored = readTaskPlanEntry(last.data)
  if (!stored) return { state: emptyTaskPlan(), record: null }
  return { state: planStateOf(stored), record: last }
}

export interface ApplyTaskPlanArgs {
  sessionId: string
  round: number
  request: TaskPlanRequest
  opts?: TaskPlanStoreOptions
}

export type ApplyTaskPlanOutcome =
  | {
      ok: true
      state: TaskPlanState
      changed: TaskChange[]
      replayed: boolean
      record: TaskPlanLogRecord
    }
  | { ok: false; code: TaskErrorCode; message: string }

const tails = new Map<string, Promise<unknown>>()

export function applyTaskPlanOperation(args: ApplyTaskPlanArgs): Promise<ApplyTaskPlanOutcome> {
  const tail = tails.get(args.sessionId) ?? Promise.resolve()
  const next = tail.then(
    () => applyUnlocked(args),
    () => applyUnlocked(args)
  )
  const settled = next.then(() => undefined, () => undefined)
  tails.set(args.sessionId, settled)
  void settled.then(() => {
    if (tails.get(args.sessionId) === settled) tails.delete(args.sessionId)
  })
  return next
}

async function applyUnlocked(args: ApplyTaskPlanArgs): Promise<ApplyTaskPlanOutcome> {
  const { state: prev, record: prevRecord } = await currentTaskPlan(args.sessionId, args.opts ?? {})

  const result = applyTaskRequest(prev, args.request, !!prevRecord && prevRecord.round === args.round)
  if (!result.ok) return result

  if (result.replayed) {
    if (!prevRecord) {
      throw new TaskPlanStoreError('read_failed', '任务日志里找不到这次重放对应的记录')
    }
    return {
      ok: true,
      state: result.state,
      changed: [],
      replayed: true,
      record: prevRecord
    }
  }

  const round = args.request.action === 'finish' && prevRecord ? prevRecord.round : args.round
  const record: TaskPlanLogRecord = {
    id: result.state.operationId ?? args.request.operationId,
    round: Number.isInteger(round) && round >= 1 ? round : 1,
    at: new Date().toISOString(),
    data: toTaskPlanEntryData(result.state)
  }
  if (!result.state.scope) record.data.scope = ''
  await appendRecord(taskPlanLogPath(args.sessionId, args.opts?.dir), record)
  return { ok: true, state: result.state, changed: result.changed, replayed: false, record }
}

async function endsWithNewline(path: string, size: number): Promise<boolean> {
  if (size <= 0) return true
  const handle = await open(path, 'r')
  try {
    const tail = Buffer.alloc(1)
    const { bytesRead } = await handle.read(tail, 0, 1, size - 1)
    return bytesRead === 1 && tail[0] === 0x0a
  } finally {
    await handle.close()
  }
}

async function appendRecord(path: string, record: TaskPlanLogRecord): Promise<void> {
  try {
    await mkdir(dirname(path), { recursive: true })
    const initialSize = await stat(path).then((s) => s.size).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return 0
      throw error
    })
    const prefix = initialSize > 0 && !(await endsWithNewline(path, initialSize)) ? '\n' : ''
    const line = serializeTaskPlanLogRecord(record)
    const payload = Buffer.from(prefix + line + '\n', 'utf8')
    const lineOffset = initialSize + Buffer.byteLength(prefix, 'utf8')
    const lineBytes = Buffer.byteLength(line, 'utf8')

    const handle = await open(path, 'a+')
    let finalSize = initialSize + payload.length
    try {
      await handle.writeFile(payload)
      await handle.sync()
      const verify = Buffer.alloc(lineBytes)
      const { bytesRead } = await handle.read(verify, 0, lineBytes, lineOffset)
      const parsed = bytesRead === lineBytes ? parseTaskPlanLogLine(verify.toString('utf8')) : null
      if (!parsed || parsed.data.revision !== record.data.revision) {
        throw new TaskPlanStoreError('write_failed', '任务日志写入后回读校验失败（这一条没有生效）')
      }
      finalSize = (await handle.stat()).size
    } finally {
      await handle.close()
    }

    if (finalSize > TASK_PLAN_LOG_MAX_BYTES) await compactTaskPlanLog(path)
  } catch (err) {
    if (err instanceof TaskPlanStoreError) throw err
    throw new TaskPlanStoreError('write_failed', `任务日志写不进去：${describe(err)}`)
  }
}

const TASK_PLAN_LOG_MAX_BYTES = 8 * 1024 * 1024
const TASK_PLAN_LOG_KEEP_RECORDS = 500

async function compactTaskPlanLog(path: string): Promise<void> {
  const text = await readFile(path, 'utf8')
  if (Buffer.byteLength(text, 'utf8') <= TASK_PLAN_LOG_MAX_BYTES) return
  const lines = text.split('\n').filter((line) => !!parseTaskPlanLogLine(line))
  const kept: string[] = []
  let bytes = 0
  for (let i = lines.length - 1; i >= 0 && kept.length < TASK_PLAN_LOG_KEEP_RECORDS; i--) {
    const size = Buffer.byteLength(lines[i] + '\n', 'utf8')
    if (kept.length && bytes + size > TASK_PLAN_LOG_MAX_BYTES) break
    kept.push(lines[i])
    bytes += size
  }
  await atomicWriteFile(path, kept.reverse().join('\n') + '\n', { durable: true })
}

function describe(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err)
}
