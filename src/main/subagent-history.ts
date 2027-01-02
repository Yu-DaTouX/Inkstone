import { pick } from '../shared/ui-lang'
import { constants, copyFile, open, readFile, readdir, stat } from 'node:fs/promises'
import { readUsageLedger } from './subagent-ledger'
import { atomicWriteFile } from './atomic-write'
import { trackPendingWrite } from './shutdown'
import { join } from 'node:path'
import type { ClearedSubagentUsage, SubagentRun, UIMessage } from '../shared/ipc'
import { readSessionMessages } from './session-reader'
import { localizeImage } from './image-store'
import { YAN_DIR } from './paths'
import { normalizeSubagentId } from '../shared/subagent-id'
import { clearedUsageOf, mergeClearedUsage } from '../shared/subagent-usage'
import type { ResumeMeta } from './subagent-resume'

export const localizeSubagentImage = (mimeType: string, data: string): string =>
  localizeImage(join(YAN_DIR, 'attachments'), mimeType, data)

export interface SubagentHistoryRecord {
  run: SubagentRun
  rootCwd: string
  resume?: ResumeMeta
}

type StoredRead = SubagentHistoryRecord | { cleared: ClearedSubagentUsage } | null

const validId = (id: unknown): id is string => normalizeSubagentId(id) !== null

const RUN_FIELDS: readonly (keyof SubagentRun)[] = [
  'images',
  'parentSessionId',
  'parentRunId',
  'parentGeneration',
  'parentTaskId',
  'parentMessageId',
  'parentMessageIds',
  'anchoredAt',
  'projectId',
  'fork',
  'sideQuestion',
  'activeSince',
  'activeMs',
  'modelPinned',
  'mcp',
  'resultPath',
  'savedOutputsPath',
  'pendingOutputs',
  'worktreeNeedsReview',
  'thinkingLevel',
  'contextUsage',
  'latestActivity',
  'progressWarning',
  'endedAt',
  'diff',
  'error',
  'endReason',
  'launchFailed',
  'dismissedAt',
  'wrapUp',
  'recovery',
  'usage',
  'brief',
  'result'
]

function storedRunFields(data: Record<string, unknown>): Partial<SubagentRun> {
  const picked: Record<string, unknown> = {}
  for (const field of RUN_FIELDS) {
    const value = data[field]
    if (value === undefined || value === null) continue
    picked[field] = value
  }
  return picked as Partial<SubagentRun>
}

function withoutTranscript(run: SubagentRun): SubagentRun {
  return run.transcript.length ? { ...run, transcript: [], transcriptOmitted: true } : run
}

const MAX_HISTORY_BYTES = 64 * 1024 * 1024
const MAX_TRANSCRIPT = 200
const READ_RETRY_MS = [25, 75, 150, 300, 450]

const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | undefined)?.code

async function readNativeSession(path: string): ReturnType<typeof readSessionMessages> {
  const read = (): ReturnType<typeof readSessionMessages> => readSessionMessages(path, { localizeImage: localizeSubagentImage })
  const history = await read()
  if (history) return history
  // 读取器把「打不开」和「不是会话」都报成 null；打不开时这里会抛出来
  await (await open(path, 'r')).close()
  return read()
}

// 记录被自动清理后只剩这里还记着花费

export class SubagentHistory {
  private records = new Map<string, SubagentHistoryRecord>()
  private hidden = new Map<string, ClearedSubagentUsage>()
  private ledger: ClearedSubagentUsage[] = []
  private loaded?: Promise<void>
  private writes = new Map<string, Promise<void>>()

  constructor(private readonly dir: string) {}

  load(): Promise<void> {
    return this.loaded ??= this.readHistory()
  }

  async forget(ids: readonly string[]): Promise<void> {
    const gone: ClearedSubagentUsage[] = []
    for (const id of ids) {
      const record = this.records.get(id)
      const usage = this.hidden.get(id) ?? (record ? clearedUsageOf(record.run) : undefined)
      if (usage) gone.push(usage)
      this.records.delete(id)
      this.hidden.delete(id)
    }
    if (!mergeClearedUsage(gone).length) return
    this.ledger = mergeClearedUsage([...this.ledger, ...gone])
  }

  clearedUsage(live?: ReadonlyMap<string, unknown>): ClearedSubagentUsage[] {
    const items = [...this.ledger]
    for (const [id, usage] of this.hidden) if (!live?.has(id)) items.push(usage)
    return mergeClearedUsage(items)
  }

  list(): SubagentHistoryRecord[] {
    return [...this.records.values()].filter(({ run }) => !this.hidden.has(run.id))
  }

  get(id: string): SubagentHistoryRecord | undefined {
    return this.hidden.has(id) ? undefined : this.records.get(id)
  }

  async full(id: string): Promise<SubagentHistoryRecord | undefined> {
    await this.writes.get(id)?.catch(() => {})
    const lite = this.get(id)
    if (!lite || !lite.run.transcriptOmitted) return lite
    const parsed = await this.readRetrying(id).catch(() => null)
    return parsed && !('cleared' in parsed) ? parsed : lite
  }

  /** 续接会接着旧过程往下写，读不到时抛错，不能从空的开始 */
  async forResume(id: string): Promise<SubagentHistoryRecord | undefined> {
    const record = await this.full(id)
    if (!record?.run.transcriptOmitted) return record
    const run = { ...record.run, transcript: await this.storedTranscript(id) }
    delete run.transcriptOmitted
    return { ...record, run }
  }

  /** 合并、清理工作树这类退不回去的步骤之前先确认记录存得回去 */
  async assertReadable(id: string): Promise<void> {
    await this.writes.get(id)?.catch(() => {})
    if (this.get(id)?.run.transcriptOmitted) await this.storedTranscript(id)
  }

  private async readHistory(): Promise<void> {
    this.ledger = await readUsageLedger(this.dir).catch(() => [])
    const files = await readdir(this.dir, { withFileTypes: true }).catch(() => [])
    for (const file of files) {
      if (!file.isFile() || !file.name.endsWith('.json') || !validId(file.name.slice(0, -5))) continue
      try {
        const record = await this.readRecord(file.name)
        if (record && 'cleared' in record) { this.hidden.set(file.name.slice(0, -5), record.cleared); continue }
        if (record) this.records.set(record.run.id, { run: withoutTranscript(record.run), rootCwd: record.rootCwd, resume: record.resume })
      } catch {
      }
    }
  }

  private async readRecord(name: string, includeHidden = false, strict = false): Promise<StoredRead> {
    const path = join(this.dir, name)
    if ((await stat(path)).size > MAX_HISTORY_BYTES) return null
    const data = JSON.parse(await readFile(path, 'utf8'))
    if (!data || data.id !== name.slice(0, -5) || typeof data.task !== 'string' ||
      !Number.isFinite(data.startedAt) || typeof data.rootCwd !== 'string' ||
      !['starting', 'running', 'done', 'error', 'cancelled'].includes(data.status)) return null
    if (data.hidden === true && !includeHidden) return { cleared: clearedUsageOf(data) }
    let transcript: UIMessage[] = Array.isArray(data.transcript)
      ? data.transcript.filter((m: UIMessage) => m && typeof m.id === 'string' && typeof m.text === 'string' && ['user', 'assistant', 'tool'].includes(m.role)).slice(-MAX_TRANSCRIPT)
      : []
    let sourceCwd: string | undefined
    let unread = false
    const interrupted = data.status === 'starting' || data.status === 'running'
    if (!Array.isArray(data.transcript) || interrupted) {
      let nativeTranscript: UIMessage[] = []
      const sessionDir = join(this.dir, 'sessions', data.id)
      try {
        const sessions = await readdir(sessionDir, { withFileTypes: true }).catch((error: unknown) => {
          if (errorCode(error) === 'ENOENT') return []
          throw error
        })
        for (const session of sessions.filter(f => f.isFile() && f.name.endsWith('.jsonl')).sort((a, b) => a.name.localeCompare(b.name))) {
          const sessionPath = join(sessionDir, session.name)
          if ((await stat(sessionPath)).size > MAX_HISTORY_BYTES) continue
          const history = await readNativeSession(sessionPath)
          if (history) {
            nativeTranscript = [...nativeTranscript, ...history.messages].slice(-MAX_TRANSCRIPT)
            sourceCwd = history.sourceCwd ?? sourceCwd
          }
        }
      } catch (error) {
        if (strict) throw error
        unread = true
      }
      if (nativeTranscript.length) transcript = nativeTranscript
    }
    const run: SubagentRun = {
      ...storedRunFields(data as Record<string, unknown>),
      id: data.id,
      task: data.task,
      cwd: typeof data.cwd === 'string' ? data.cwd : sourceCwd ?? data.rootCwd,
      model: typeof data.model === 'string' ? data.model : [...transcript].reverse().find(m => m.role === 'assistant' && m.model)?.model,
      isolation: ['controlled-cwd', 'shared-cwd', 'worktree'].includes(data.isolation) ? data.isolation : 'shared-cwd',
      status: data.status,
      startedAt: data.startedAt,
      transcript: unread ? [] : transcript,
      ...(unread ? { transcriptOmitted: true } : {}),
      toolCalls: !interrupted && Number.isFinite(data.toolCalls) ? data.toolCalls : transcript.reduce((n, m) => n + (m.toolCalls?.length ?? 0), 0),
      review: data.review ?? 'none',
      ...(interrupted ? { status: 'cancelled', endReason: 'interrupted', endedAt: data.endedAt ?? (await stat(path)).mtimeMs,
        latestActivity: pick('应用退出时未完成，运行已中断；可续派接着做', 'Run interrupted when the app quit; send a message to resume it') } : {})
    }
    return { run, rootCwd: data.rootCwd, resume: data.resume && typeof data.resume === 'object' ? data.resume as ResumeMeta : undefined }
  }

  private async readRetrying(id: string, includeHidden = false): Promise<StoredRead> {
    const name = `${id}.json`
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.readRecord(name, includeHidden, true)
      } catch (error) {
        if (error instanceof SyntaxError || attempt >= READ_RETRY_MS.length) throw error
        if (errorCode(error) === 'ENOENT' && await this.recordGone(name)) throw error
        await new Promise((done) => setTimeout(done, READ_RETRY_MS[attempt]))
      }
    }
  }

  private recordGone(name: string): Promise<boolean> {
    return stat(join(this.dir, name)).then(() => false, (error: unknown) => errorCode(error) === 'ENOENT')
  }

  /** 读不到不等于没有：当成空的写回去，原来的过程就丢了 */
  private async storedTranscript(id: string): Promise<UIMessage[]> {
    const name = `${id}.json`
    try {
      const record = await this.readRetrying(id, true)
      if (record && !('cleared' in record)) return record.run.transcript
    } catch (error) {
      if (errorCode(error) === 'ENOENT' && await this.recordGone(name)) return []
      if (!(error instanceof SyntaxError)) {
        const reason = error instanceof Error ? error.message : String(error)
        throw new Error(pick(`子 Agent的对话记录暂时读不到，为免丢失没有改写，请稍后再试：${reason}`, `The subagent transcript could not be read, so it was left unchanged to avoid losing it; try again shortly: ${reason}`), { cause: error })
      }
    }
    // 内容坏了或超出上限，重试也没用：原件另存一份再写；按修改时间命名，同一份坏文件不重复存
    const file = join(this.dir, name)
    await copyFile(file, `${file}.${Math.round((await stat(file)).mtimeMs)}.bak`, constants.COPYFILE_EXCL).catch((error: unknown) => {
      if (errorCode(error) !== 'EEXIST') throw error
    })
    return []
  }

  async save(run: SubagentRun, rootCwd: string, extra: Record<string, unknown> = {}, hide = false): Promise<void> {
    if (!validId(run.id)) throw new Error('无效的子代理运行身份')
    const snapshot = JSON.parse(JSON.stringify(run)) as SubagentRun
    const previous = this.writes.get(run.id) ?? Promise.resolve()
    const next = previous.catch(() => {}).then(async () => {
      if (snapshot.transcriptOmitted) {
        snapshot.transcript = await this.storedTranscript(run.id)
        delete snapshot.transcriptOmitted
      }
      const dismissedAt = this.records.get(run.id)?.run.dismissedAt
      const saved = snapshot.status === 'error' && typeof dismissedAt === 'number' && Number.isFinite(dismissedAt)
        ? { ...snapshot, dismissedAt }
        : snapshot
      const resume = (extra.resume as ResumeMeta | undefined) ?? this.records.get(run.id)?.resume
      const record = { ...extra, ...(resume ? { resume } : {}), ...saved, rootCwd, schemaVersion: 1, hidden: hide || this.hidden.has(run.id) }
      await atomicWriteFile(join(this.dir, `${run.id}.json`), JSON.stringify(record, null, 2), { durable: true, strictReplace: true })
      this.records.set(run.id, { run: withoutTranscript(saved), rootCwd, resume })
    })
    this.writes.set(run.id, trackPendingWrite(next))
    try { await next } finally { if (this.writes.get(run.id) === next) this.writes.delete(run.id) }
  }

  async hide(run: SubagentRun, rootCwd: string): Promise<void> {
    await this.save(run, rootCwd, {}, true)
    this.hidden.set(run.id, clearedUsageOf(run))
    this.records.delete(run.id)
  }

  adoptHidden(id: string, from: string, to: string): Promise<void> {
    const usage = this.hidden.get(id)
    if (usage?.parentSessionId !== from) return Promise.resolve()
    this.hidden.set(id, { ...usage, parentSessionId: to })
    const path = join(this.dir, id + '.json')
    const previous = this.writes.get(id) ?? Promise.resolve()
    const next = previous.catch(() => {}).then(async () => {
      const record = JSON.parse(await readFile(path, 'utf8'))
      if (record.id !== id || !record.hidden || record.parentSessionId !== from) return
      record.parentSessionId = to
      await atomicWriteFile(path, JSON.stringify(record, null, 2), { durable: true, strictReplace: true })
    })
    this.writes.set(id, trackPendingWrite(next))
    return next.finally(() => { if (this.writes.get(id) === next) this.writes.delete(id) })
  }

  async unhide(run: SubagentRun, rootCwd: string): Promise<void> {
    this.hidden.delete(run.id)
    await this.save(run, rootCwd)
  }
}
