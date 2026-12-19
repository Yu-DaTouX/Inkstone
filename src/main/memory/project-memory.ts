import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { basename, join, relative } from 'node:path'
import type { MemoryItem, ProjectMemoryAction, ProjectMemoryView } from '../../shared/project-memory'
import { atomicWriteFile } from '../atomic-write'
import { cwdKey, memoryOrigin, memoryPrompt, projectHistory, sourcePath, userEvidence, type EvidenceRef, type MemoryJob, type MemorySource } from './memory-history'
import { noteFields, searchMemory, usableText } from './memory-index'

export const MEMORY_IDLE_MS = 50 * 60_000
const DAILY_LIMIT = 12
const MAX_ATTEMPTS = 2
const GLOBAL_KEY = 'inkstone:global-memory:v1'

interface StoredItem extends MemoryItem { source: MemorySource; refs?: EvidenceRef[] }
interface Book {
  scope: 'global'
  enabled: boolean
  epoch: string
  model: string
  items: StoredItem[]
  jobs: MemoryJob[]
  day: string
  calls: number
}

export interface MemoryContext extends MemorySource {
  epoch: string
  before: string | null
  current: () => boolean
}

interface Options {
  root: string
  sessions: string
  readonly: boolean
  resolveProject: (cwd: string) => Promise<string | undefined>
  summarize: (model: string, prompt: string, signal: AbortSignal) => Promise<string>
  now?: () => number
}

function expose(row: StoredItem): MemoryItem {
  const { source: _source, refs: _refs, ...item } = row
  return item
}

function forRecall(row: StoredItem, ctx: MemoryContext) {
  const name = basename(row.source.cwd)
  return { ...expose(row), sourceProject: usableText(name) ? name.slice(0, 96) : undefined, sameWorkspace: cwdKey(row.source.cwd) === cwdKey(ctx.cwd) }
}

function checkVersion(item: StoredItem | undefined, version: unknown): asserts item is StoredItem {
  if (!item || item.version !== version) throw new Error('Memory missing or changed; read again.')
}

function checkTitle(book: Book, title: string, id?: string): void {
  if (book.items.some(i => i.kind === 'note' && i.id !== id && i.title.toLowerCase() === title.toLowerCase())) {
    throw new Error('Topic exists; search and update by id and version')
  }
}

function addItem(book: Book, source: MemorySource, entryId: string | null, kind: MemoryItem['kind'], fields: Pick<MemoryItem, 'title' | 'text' | 'anchors'>, now: number, model?: string) {
  const { file, sessionId, cwd, projectId } = source
  const item: StoredItem = { id: randomUUID(), version: 1, kind, ...fields, sessionId, entryId, pinned: false, updatedAt: now, source: { file, sessionId, cwd, projectId }, model }
  book.items.unshift(item)
  if (kind !== 'note') {
    let count = 0
    book.items = book.items.filter(i => i.kind === 'note' || cwdKey(i.source.cwd) !== cwdKey(cwd) || ++count <= 200)
  }
  return item
}

export class ProjectMemory {
  private chain = Promise.resolve()
  private active?: { controller: AbortController; session: string }
  private processing = false
  private readonly now: () => number
  constructor(private readonly options: Options) { this.now = options.now ?? Date.now }

  private path(project: string): string {
    return join(this.options.root, `${createHash('sha256').update(project).digest('hex')}.json`)
  }

  private async load(legacy?: Map<string, string>): Promise<Book> {
    const file = this.path(GLOBAL_KEY)
    const day = new Date(this.now()).toISOString().slice(0, 10)
    if (existsSync(file)) {
      const book: Book = JSON.parse(await readFile(file, 'utf8'))
      if (book.scope !== 'global' || !Array.isArray(book.items) || !Array.isArray(book.jobs)) throw new Error('Invalid memory file')
      if (day !== book.day) { book.calls = 0; book.day = day }
      return book
    }
    // Keep saved records, not project-specific grants to send excerpts to a model.
    const book: Book = { scope: 'global', enabled: false, model: '', items: [], jobs: [], epoch: randomUUID(), day, calls: 0 }
    if (!existsSync(this.options.root)) return book
    for (const name of await readdir(this.options.root)) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue
      const path = join(this.options.root, name)
      const raw = await readFile(path, 'utf8')
      const old = JSON.parse(raw)
      if (old.migrated || typeof old.project !== 'string' || this.path(old.project) !== path || !Array.isArray(old.items)) continue
      for (const item of old.items as StoredItem[]) {
        item.source.projectId = old.project
        book.items.push(item)
      }
      if (old.day === day && Number.isSafeInteger(old.calls) && old.calls > 0) book.calls += old.calls
      legacy?.set(path, raw)
    }
    book.items.sort((a, b) => b.updatedAt - a.updatedAt)
    return book
  }

  private transaction<T>(update: (book: Book) => Promise<T> | T): Promise<T> {
    const result = this.chain.then(async () => {
      if (this.options.readonly) throw new Error('Read-only profile')
      const legacy = new Map<string, string>()
      const book = await this.load(legacy)
      const value = await update(book)
      await atomicWriteFile(this.path(GLOBAL_KEY), JSON.stringify(book), { strictReplace: true })
      // Publish first, then retire only the exact shards incorporated into the new book.
      for (const [path, raw] of legacy) {
        if (await readFile(path, 'utf8') === raw) {
          await atomicWriteFile(path, JSON.stringify({ migrated: true, project: JSON.parse(raw).project, enabled: false, items: [], jobs: [] }), { strictReplace: true })
        }
      }
      return value
    })
    this.chain = result.then(() => undefined, () => undefined)
    return result
  }

  private async visible(book: Book): Promise<StoredItem[]> {
    const paths = new Map<string, boolean>()
    const visible: StoredItem[] = []
    for (const item of book.items) {
      const key = JSON.stringify(item.source)
      if (!paths.has(key)) paths.set(key, !!await sourcePath(this.options.sessions, item.source))
      if (paths.get(key)) visible.push(item)
    }
    return visible
  }

  private abort(session?: string): void {
    if (this.active && (!session || session === this.active.session)) this.active.controller.abort()
  }

  async manage(action?: ProjectMemoryAction): Promise<ProjectMemoryView> {
    if (action && action.action !== 'inspect') {
      if (action.action === 'configure') this.abort()
      await this.transaction(async book => {
        if (action.action === 'configure') {
          if (typeof action.enabled !== 'boolean' || typeof action.model !== 'string' || (action.model && (!/^[\w.-]+\/[^\s]{1,240}$/.test(action.model) || action.model.startsWith('antigravity/')))) throw new Error('Invalid summary model')
          book.enabled = action.enabled
          book.model = action.enabled ? action.model : ''
          book.epoch = randomUUID()
          book.jobs = []
          return
        }
        const item = book.items.find(i => i.id === action.id)
        checkVersion(item, action.version)
        if (action.action === 'forget') this.forget(book, item)
        else if (action.action === 'edit' && typeof action.pinned === 'boolean' && (item.kind === 'note' || !action.pinned)) {
          if (!await sourcePath(this.options.sessions, item.source)) throw new Error('Memory source unavailable')
          const { title = item.title, text, anchors = item.anchors, pinned } = action
          const fields = noteFields({ title, text, anchors }, item.kind === 'checkpoint' ? 6000 : 2000)
          if (item.kind === 'note' && fields.title !== item.title) checkTitle(book, fields.title, item.id)
          // User corrections apply only to the memory copy. Do not reattach superseded quotes on recall.
          if (item.text !== fields.text) delete item.refs
          Object.assign(item, fields, { pinned, version: item.version + 1, updatedAt: this.now() })
        } else throw new Error('Invalid memory change')
      })
    }
    await this.chain
    const book = await this.load()
    const jobs = book.jobs.filter(j => j.due > 0 && book.model)
    const items = await this.visible(book)
    let statements: string[] | undefined
    let origin: ProjectMemoryView['origin']
    if (action?.action === 'inspect') {
      const item = items.find(i => i.id === action.id)
      checkVersion(item, action.version)
      const file = await sourcePath(this.options.sessions, item.source)
      if (!file) throw new Error('Memory source unavailable')
      origin = await memoryOrigin(file, item.source.anchorId ?? item.entryId)
      if (item.refs?.length) statements = (await userEvidence(file, item.refs)).map(s => s.quote)
      checkVersion((await this.load()).items.find(i => i.id === action.id), action.version)
      if (await sourcePath(this.options.sessions, item.source) !== file) throw new Error('Memory source unavailable')
    }
    const rows = items.map(i => ({ ...expose(i), sourceCwd: i.source.cwd, sourceProjectId: i.source.projectId }))
    return { enabled: book.enabled, model: book.model, items: rows, origin, statements, pending: jobs.filter(j => j.attempts < MAX_ATTEMPTS).length,
      failed: jobs.filter(j => j.attempts >= MAX_ATTEMPTS).length, callsToday: book.calls, readOnly: this.options.readonly }
  }

  private forget(book: Book, item: StoredItem): void {
    this.abort(item.sessionId)
    // Drop dependent summaries as a unit. Future ranges begin after the next live user turn's boundary.
    book.items = book.items.filter(i => i.id !== item.id && (i.kind === 'note' || i.sessionId !== item.sessionId))
    book.jobs = book.jobs.filter(j => j.sessionId !== item.sessionId)
    book.epoch = randomUUID()
  }

  async begin(cwd: string, sessionId: string, file: string, before: string | null, current: () => boolean): Promise<MemoryContext | undefined> {
    if (this.options.readonly || !existsSync(this.path(GLOBAL_KEY))) return
    await this.chain
    const book = await this.load()
    if (!book.enabled || !current()) return
    const projectId = await this.options.resolveProject(cwd)
    if (!current()) return
    this.abort(sessionId)
    const pending = book.jobs.find(j => j.sessionId === sessionId)
    if (book.model && pending?.due) await this.transaction(b => {
      const job = b.jobs.find(j => j.revision === pending.revision)
      if (job) { job.due = this.now() + MEMORY_IDLE_MS; job.revision = randomUUID() }
    })
    return { projectId, cwd, sessionId, file: relative(this.options.sessions, file), before, epoch: book.epoch, current }
  }

  private check(ctx: MemoryContext, book: Book): void {
    if (!book.enabled || ctx.epoch !== book.epoch || !ctx.current()) throw new Error('Memory scope changed')
  }

  async use(ctx: MemoryContext, input: Record<string, unknown>, leaf: string | null) {
    const { action, id, version } = input
    if (action === 'read' || action === 'search') {
      await this.chain
      const book = await this.load()
      this.check(ctx, book)
      if (action === 'search') {
        const items = await this.visible(book)
        this.check(ctx, await this.load())
        return searchMemory(items.map(i => forRecall(i, ctx)), typeof input.query === 'string' ? input.query : '', Number(input.page))
      }
      const item = book.items.find(i => i.id === id)
      const file = item && await sourcePath(this.options.sessions, item.source)
      if (!item || !file) throw new Error('Memory not available')
      const statements = item.refs?.length ? await userEvidence(file, item.refs) : []
      const latest = await this.load()
      this.check(ctx, latest)
      checkVersion(latest.items.find(i => i.id === id), item.version)
      return { item: forRecall(item, ctx), ...(statements.length ? { historicalUserStatements: statements } : {}) }
    }
    return this.transaction(async book => {
      this.check(ctx, book)
      if (!await sourcePath(this.options.sessions, ctx) || !ctx.current()) throw new Error('Session unavailable')
      const item = book.items.find(i => i.id === id)
      if (id) {
        checkVersion(item, version)
        if (item.pinned || item.kind !== 'note') throw new Error('Protected memory')
        if (!await sourcePath(this.options.sessions, item.source) || !ctx.current()) throw new Error('Memory source unavailable')
        if (action === 'forget') { this.forget(book, item); return { forgotten: id } }
      }
      if (action !== 'write') throw new Error('Invalid memory action')
      const fields = noteFields(input)
      if (!item || fields.title !== item.title) checkTitle(book, fields.title, item?.id)
      if (item) {
        Object.assign(item, fields, { version: item.version + 1, updatedAt: this.now(), entryId: leaf, sessionId: ctx.sessionId,
          source: { file: ctx.file, sessionId: ctx.sessionId, cwd: ctx.cwd, projectId: ctx.projectId } })
        return { id: item.id, version: item.version }
      }
      if (book.items.filter(i => i.kind === 'note' && cwdKey(i.source.cwd) === cwdKey(ctx.cwd)).length >= 100) throw new Error('Notebook for this source full')
      const added = addItem(book, ctx, leaf, 'note', fields, this.now())
      return { id: added.id, version: added.version }
    })
  }

  async settled(ctx: MemoryContext, end: string, checkpoint?: string): Promise<void> {
    if (!ctx.current() || end === ctx.before) return
    await this.transaction(book => {
      this.check(ctx, book)
      const prior = book.jobs.find(j => j.sessionId === ctx.sessionId)
      if (prior?.ranges.at(-1)?.end === end && !checkpoint) return
      const job: MemoryJob = prior ?? { sessionId: ctx.sessionId, cwd: ctx.cwd, projectId: ctx.projectId, file: ctx.file, ranges: [], revision: '', attempts: 0, due: 0 }
      if (prior && (prior.file !== ctx.file || cwdKey(prior.cwd) !== cwdKey(ctx.cwd))) throw new Error('Session moved')
      const last = job.ranges.at(-1)
      if (last && (last.end === ctx.before || last.before === ctx.before)) last.end = end
      else job.ranges.push({ before: ctx.before, end })
      job.ranges = job.ranges.slice(-512)
      if (checkpoint) job.checkpoint = checkpoint
      job.revision = randomUUID()
      job.due = this.now() + MEMORY_IDLE_MS
      job.attempts = 0
      book.jobs = [job, ...book.jobs.filter(j => j !== prior)].slice(0, 200)
    })
  }

  async rewind(sessionId: string): Promise<void> {
    await this.removeSource(sessionId, false)
  }

  async removeSource(sessionId: string, purge = true): Promise<void> {
    if (this.options.readonly) return
    this.abort(sessionId)
    await this.chain
    const book = await this.load()
    if (!book.items.some(i => i.sessionId === sessionId) && !book.jobs.some(j => j.sessionId === sessionId)) return
    await this.transaction(b => {
      b.jobs = b.jobs.filter(j => j.sessionId !== sessionId)
      b.items = b.items.filter(i => i.sessionId !== sessionId || (!purge && i.kind === 'note'))
    })
  }

  async tick(checkpointOnly = false): Promise<void> {
    if (this.processing || this.options.readonly) return
    this.processing = true
    try {
      if (!existsSync(this.path(GLOBAL_KEY))) return
      const book = await this.load()
      if (!book.enabled) return
      const ready = book.jobs.filter(j => j.attempts < MAX_ATTEMPTS && j.due && (j.checkpoint || (!checkpointOnly && book.model && book.calls < DAILY_LIMIT && j.due <= this.now())))
      for (const job of ready.reverse()) {
        const file = await sourcePath(this.options.sessions, job)
        if (!file) continue
        const controller = new AbortController()
        this.active = { session: job.sessionId, controller }
        try { await this.process(book, job, file, controller.signal) }
        catch {
          if (!controller.signal.aborted) await this.transaction(b => {
            const current = b.jobs.find(j => j.revision === job.revision)
            if (current) { current.attempts++; current.due = this.now() + 10 * 60_000; current.checkpoint = undefined }
          })
        } finally { this.active = undefined }
        return
      }
    } finally { this.processing = false }
  }

  stop(): void { this.active?.controller.abort() }

  private async process(book: Book, job: MemoryJob, file: string, signal: AbortSignal): Promise<void> {
    const history = await projectHistory(file, job)
    const end = job.ranges.at(-1)!.end
    const currentJob = (b: Book) => b.enabled && book.epoch === b.epoch && !signal.aborted ? b.jobs.find(j => j.revision === job.revision) : undefined
    if (job.checkpoint) {
      await this.transaction(b => {
        const current = currentJob(b)
        if (!current) return
        current.checkpoint = undefined
        if (!history.checkpoint) return
        b.items = b.items.filter(i => i.sessionId !== job.sessionId || i.kind !== 'checkpoint')
        const title = history.checkpoint.split('\n').map(s => s.replace(/^[#\s*-]+/, '')).find(s => s.length > 12)?.slice(0, 100) || 'Compaction'
        addItem(b, job, job.checkpoint!, 'checkpoint', { title, text: history.checkpoint, anchors: [] }, this.now())
        current.summarized = history.cut
        if (!history.text) { current.covered = end; current.due = 0 }
      })
      return
    }
    let fields: ReturnType<typeof noteFields> | undefined
    if (history.text) {
      const reserved = await this.transaction(b => {
        if (!currentJob(b) || b.calls >= DAILY_LIMIT) return false
        b.calls++
        return true
      })
      if (!reserved || signal.aborted || await sourcePath(this.options.sessions, job) !== file) return
      const result = await this.options.summarize(book.model, memoryPrompt(history.text), signal)
      const raw = JSON.parse(result.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''))
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid summary')
      if (Object.keys(raw).length) fields = noteFields(raw)
    }
    if (signal.aborted || await sourcePath(this.options.sessions, job) !== file) return
    if ((await projectHistory(file, job)).digest !== history.digest) throw new Error('History changed')
    await this.transaction(b => {
      const current = currentJob(b)
      if (!current) return
      current.covered = history.partial ? history.through : end
      if (fields) {
        const item = addItem(b, job, current.covered!, 'episode', fields, this.now(), book.model)
        item.refs = history.refs
        item.source.anchorId = history.anchorId
      }
      current.due = history.partial ? this.now() + MEMORY_IDLE_MS : 0
      current.attempts = 0
    })
  }
}
