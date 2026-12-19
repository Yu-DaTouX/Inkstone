import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import type { MemoryItem, ProjectMemoryAction, ProjectMemoryView } from '../../shared/project-memory'
import { atomicWriteFile } from '../atomic-write'
import { cwdKey, memoryPrompt, projectHistory, sourcePath, userEvidence, type EvidenceRef, type MemoryJob, type MemorySource } from './memory-history'
import { noteFields, searchMemory } from './memory-index'

export const MEMORY_IDLE_MS = 50 * 60_000
const DAILY_LIMIT = 12
const MAX_ATTEMPTS = 2

interface StoredItem extends MemoryItem { source: MemorySource; refs?: EvidenceRef[] }
interface Book {
  project: string
  enabled: boolean
  epoch: string
  model: string
  items: StoredItem[]
  jobs: MemoryJob[]
  day: string
  calls: number
}

export interface MemoryContext extends MemorySource {
  project: string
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

function checkVersion(item: StoredItem | undefined, version: unknown): asserts item is StoredItem {
  if (!item || item.version !== version) throw new Error('Memory missing or changed; read again.')
}

function checkTitle(book: Book, title: string, id?: string): void {
  if (book.items.some(i => i.kind === 'note' && i.id !== id && i.title.toLowerCase() === title.toLowerCase())) {
    throw new Error('Topic exists; search and update by id and version')
  }
}

function addItem(book: Book, source: MemorySource, entryId: string | null, kind: MemoryItem['kind'], fields: Pick<MemoryItem, 'title' | 'text' | 'anchors'>, now: number, model?: string) {
  const { file, sessionId, cwd } = source
  const item: StoredItem = { id: randomUUID(), version: 1, kind, ...fields, sessionId, entryId, pinned: false, updatedAt: now, source: { file, sessionId, cwd }, model }
  book.items.unshift(item)
  if (kind !== 'note') {
    let count = 0
    book.items = book.items.filter(i => i.kind === 'note' || ++count <= 200)
  }
  return item
}

export class ProjectMemory {
  private chain = Promise.resolve()
  private active?: { controller: AbortController; project: string; session: string }
  private processing = false
  private readonly now: () => number
  constructor(private readonly options: Options) { this.now = options.now ?? Date.now }

  private path(project: string): string {
    return join(this.options.root, `${createHash('sha256').update(project).digest('hex')}.json`)
  }

  private async load(project: string): Promise<Book> {
    const file = this.path(project)
    const book: Book = existsSync(file) ? JSON.parse(await readFile(file, 'utf8')) : {
      project, enabled: false, model: '', items: [], jobs: [], epoch: randomUUID(), day: '', calls: 0
    }
    if (book.project !== project || !Array.isArray(book.items) || !Array.isArray(book.jobs)) throw new Error('Invalid memory file')
    const day = new Date(this.now()).toISOString().slice(0, 10)
    if (day !== book.day) { book.calls = 0; book.day = day }
    return book
  }

  // Single desktop host; publish a whole project atomically, never hold the queue during inference.
  private transaction<T>(project: string, update: (book: Book) => Promise<T> | T): Promise<T> {
    const result = this.chain.then(async () => {
      if (this.options.readonly) throw new Error('Read-only profile')
      const book = await this.load(project)
      const value = await update(book)
      await atomicWriteFile(this.path(project), JSON.stringify(book), { strictReplace: true })
      return value
    })
    this.chain = result.then(() => undefined, () => undefined)
    return result
  }

  private async visible(book: Book, cwd?: string): Promise<StoredItem[]> {
    const paths = new Map<string, boolean>()
    const visible: StoredItem[] = []
    for (const item of book.items) {
      if (cwd && item.kind !== 'note' && cwdKey(cwd) !== cwdKey(item.source.cwd)) continue
      const key = JSON.stringify(item.source)
      if (!paths.has(key)) paths.set(key, !!await sourcePath(this.options.sessions, item.source))
      if (paths.get(key)) visible.push(item)
    }
    return visible
  }

  private abort(project: string, session?: string): void {
    if (this.active?.project === project && (!session || session === this.active.session)) this.active.controller.abort()
  }

  async manage(project: string, action?: ProjectMemoryAction): Promise<ProjectMemoryView> {
    if (action && action.action !== 'inspect') {
      if (action.action === 'configure') this.abort(project)
      await this.transaction(project, async book => {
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
          if (item.kind === 'note') checkTitle(book, fields.title, item.id)
          // User corrections apply only to the memory copy. Do not reattach superseded quotes on recall.
          if (item.text !== fields.text) delete item.refs
          Object.assign(item, fields, { pinned, version: item.version + 1, updatedAt: this.now() })
        } else throw new Error('Invalid memory change')
      })
    }
    await this.chain
    const book = await this.load(project)
    const jobs = book.jobs.filter(j => j.due > 0 && book.model)
    const items = await this.visible(book)
    let statements: string[] | undefined
    if (action?.action === 'inspect') {
      const item = items.find(i => i.id === action.id)
      checkVersion(item, action.version)
      if (item.refs?.length) {
        const file = await sourcePath(this.options.sessions, item.source)
        if (!file) throw new Error('Memory source unavailable')
        statements = (await userEvidence(file, item.refs)).map(s => s.quote)
        checkVersion((await this.load(project)).items.find(i => i.id === action.id), action.version)
      }
    }
    return { enabled: book.enabled, model: book.model, items: items.map(expose), statements, pending: jobs.filter(j => j.attempts < MAX_ATTEMPTS).length,
      failed: jobs.filter(j => j.attempts >= MAX_ATTEMPTS).length, callsToday: book.calls, readOnly: this.options.readonly }
  }

  private forget(book: Book, item: StoredItem): void {
    this.abort(book.project, item.sessionId)
    // Drop dependent summaries as a unit. Future ranges begin after the next live user turn's boundary.
    book.items = book.items.filter(i => i.id !== item.id && (i.kind === 'note' || i.sessionId !== item.sessionId))
    book.jobs = book.jobs.filter(j => j.sessionId !== item.sessionId)
    book.epoch = randomUUID()
  }

  async begin(cwd: string, sessionId: string, file: string, before: string | null, current: () => boolean): Promise<MemoryContext | undefined> {
    if (this.options.readonly || !existsSync(this.options.root)) return
    const project = await this.options.resolveProject(cwd)
    if (!project) return
    await this.chain
    const book = await this.load(project)
    if (!book.enabled || !current()) return
    this.abort(project, sessionId)
    const pending = book.jobs.find(j => j.sessionId === sessionId)
    if (book.model && pending?.due) await this.transaction(project, b => {
      const job = b.jobs.find(j => j.revision === pending.revision)
      if (job) { job.due = this.now() + MEMORY_IDLE_MS; job.revision = randomUUID() }
    })
    return { project, cwd, sessionId, file: relative(this.options.sessions, file), before, epoch: book.epoch, current }
  }

  private async check(ctx: MemoryContext, book: Book): Promise<void> {
    if (!book.enabled || ctx.epoch !== book.epoch || !ctx.current() || await this.options.resolveProject(ctx.cwd) !== ctx.project || !ctx.current()) throw new Error('Memory scope changed')
  }

  async use(ctx: MemoryContext, input: Record<string, unknown>, leaf: string | null) {
    const { action, id, version } = input
    if (action === 'read' || action === 'search') {
      await this.chain
      const book = await this.load(ctx.project)
      await this.check(ctx, book)
      if (action === 'search') {
        const items = await this.visible(book, ctx.cwd)
        await this.check(ctx, await this.load(ctx.project))
        return searchMemory(items, typeof input.query === 'string' ? input.query : '', Number(input.page))
      }
      const item = book.items.find(i => i.id === id && (i.kind === 'note' || cwdKey(i.source.cwd) === cwdKey(ctx.cwd)))
      const file = item && await sourcePath(this.options.sessions, item.source)
      if (!item || !file) throw new Error('Memory not available')
      const statements = item.refs?.length ? await userEvidence(file, item.refs) : []
      const latest = await this.load(ctx.project)
      await this.check(ctx, latest)
      checkVersion(latest.items.find(i => i.id === id), item.version)
      return { item: expose(item), ...(statements.length ? { historicalUserStatements: statements } : {}) }
    }
    return this.transaction(ctx.project, async book => {
      await this.check(ctx, book)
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
      checkTitle(book, fields.title, item?.id)
      if (item) {
        Object.assign(item, fields, { version: item.version + 1, updatedAt: this.now(), entryId: leaf, sessionId: ctx.sessionId,
          source: { file: ctx.file, sessionId: ctx.sessionId, cwd: ctx.cwd } })
        return { id: item.id, version: item.version }
      }
      if (book.items.filter(i => i.kind === 'note').length >= 100) throw new Error('Project notebook full')
      const added = addItem(book, ctx, leaf, 'note', fields, this.now())
      return { id: added.id, version: added.version }
    })
  }

  async settled(ctx: MemoryContext, end: string, checkpoint?: string): Promise<void> {
    if (!ctx.current() || end === ctx.before) return
    await this.transaction(ctx.project, async book => {
      await this.check(ctx, book)
      const prior = book.jobs.find(j => j.sessionId === ctx.sessionId)
      if (prior?.ranges.at(-1)?.end === end && !checkpoint) return
      const job: MemoryJob = prior ?? { sessionId: ctx.sessionId, cwd: ctx.cwd, file: ctx.file, ranges: [], revision: '', attempts: 0, due: 0 }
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
    for (const project of await this.projects()) {
      this.abort(project, sessionId)
      const book = await this.load(project)
      if (!book.items.some(i => i.sessionId === sessionId) && !book.jobs.some(j => j.sessionId === sessionId)) continue
      await this.transaction(project, b => {
        b.jobs = b.jobs.filter(j => j.sessionId !== sessionId)
        b.items = b.items.filter(i => i.sessionId !== sessionId || (!purge && i.kind === 'note'))
      })
    }
  }

  private async projects(): Promise<string[]> {
    if (!existsSync(this.options.root)) return []
    const projects: string[] = []
    for (const name of await readdir(this.options.root)) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue
      const path = join(this.options.root, name)
      try {
        const id = JSON.parse(await readFile(path, 'utf8')).project
        if (typeof id === 'string' && this.path(id) === path) projects.push(id)
      } catch { /* A broken project must not stop other projects' queues or source cleanup. */ }
    }
    return projects
  }

  async tick(checkpointOnly = false): Promise<void> {
    if (this.processing || this.options.readonly) return
    this.processing = true
    try {
      for (const project of await this.projects()) {
        const book = await this.load(project)
        if (!book.enabled) continue
        const ready = book.jobs.filter(j => j.attempts < MAX_ATTEMPTS && j.due && (j.checkpoint || (!checkpointOnly && book.model && book.calls < DAILY_LIMIT && j.due <= this.now())))
        for (const job of ready.reverse()) {
          if (await this.options.resolveProject(job.cwd) !== project) continue
          const file = await sourcePath(this.options.sessions, job)
          if (!file) continue
          const controller = new AbortController()
          this.active = { project, session: job.sessionId, controller }
          try { await this.process(book, job, file, controller.signal) }
          catch {
            if (!controller.signal.aborted) await this.transaction(project, b => {
              const current = b.jobs.find(j => j.revision === job.revision)
              if (current) { current.attempts++; current.due = this.now() + 10 * 60_000; current.checkpoint = undefined }
            })
          } finally { this.active = undefined }
          return
        }
      }
    } finally { this.processing = false }
  }

  stop(): void { this.active?.controller.abort() }

  private async process(book: Book, job: MemoryJob, file: string, signal: AbortSignal): Promise<void> {
    const history = await projectHistory(file, job)
    const end = job.ranges.at(-1)!.end
    const project = book.project
    const currentJob = (b: Book) => b.enabled && book.epoch === b.epoch && !signal.aborted ? b.jobs.find(j => j.revision === job.revision) : undefined
    if (job.checkpoint) {
      await this.transaction(project, b => {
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
      const reserved = await this.transaction(project, b => {
        if (!currentJob(b) || b.calls >= DAILY_LIMIT) return false
        b.calls++
        return true
      })
      if (!reserved || signal.aborted || await sourcePath(this.options.sessions, job) !== file || await this.options.resolveProject(job.cwd) !== project || signal.aborted) return
      const result = await this.options.summarize(book.model, memoryPrompt(history.text), signal)
      const raw = JSON.parse(result.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''))
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid summary')
      if (Object.keys(raw).length) fields = noteFields(raw)
    }
    if (signal.aborted || await this.options.resolveProject(job.cwd) !== project || await sourcePath(this.options.sessions, job) !== file) return
    if ((await projectHistory(file, job)).digest !== history.digest) throw new Error('History changed')
    await this.transaction(project, b => {
      const current = currentJob(b)
      if (!current) return
      current.covered = history.partial ? history.through : end
      if (fields) addItem(b, job, current.covered!, 'episode', fields, this.now(), book.model).refs = history.refs
      current.due = history.partial ? this.now() + MEMORY_IDLE_MS : 0
      current.attempts = 0
    })
  }
}
