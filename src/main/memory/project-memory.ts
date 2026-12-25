import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { basename, join, relative } from 'node:path'
import type { MemoryItem, MemoryKind, MemoryScope, ProjectMemoryAction, ProjectMemoryView } from '../../shared/project-memory'
import { atomicWriteFile } from '../atomic-write'
import { cwdKey, memoryOrigin, projectHistory, sourcePath, userEvidence, type EvidenceRef, type MemoryJob, type MemorySource } from './memory-history'
import { noteFields, searchMemory, similarText, usableText } from './memory-index'
import { homeKey, projectKey, selectProfile } from './memory-profile'

const MAX_ATTEMPTS = 3
const MAX_SAVED = 400
const MAX_PROFILES = 200
const GLOBAL_KEY = 'inkstone:global-memory:v1'
const WRITABLE: readonly MemoryKind[] = ['preference', 'correction', 'note']

interface StoredItem extends Omit<MemoryItem, 'scope'> {
  scope?: MemoryScope
  /** Project the entry belongs to when its scope is 'project'; survives later updates from other chats. */
  home?: string
  source: MemorySource
  refs?: EvidenceRef[]
}
interface Snapshot { key: string; text: string; at: number }
interface Book {
  scope: 'global'
  enabled: boolean
  epoch: string
  items: StoredItem[]
  jobs: MemoryJob[]
  /** The resident text each chat started with, so restarts and later saves never rewrite its system prompt. */
  snapshots: Record<string, Snapshot>
}

export interface MemoryContext extends MemorySource {
  epoch: string
  before: string | null
  /** Host-started turns (notices, continuations) may use the tool but never extend checkpoint ranges. */
  record: boolean
  profile: string
  current: () => boolean
}

interface Options {
  root: string
  sessions: string
  readonly: boolean
  resolveProject: (cwd: string) => Promise<string | undefined>
  now?: () => number
}

// Compaction summaries quote a chat and follow its lifecycle; saved preferences, corrections and notes outlive it.
const derived = (item: StoredItem): boolean => item.kind === 'checkpoint' || item.kind === 'episode'
/** Entries a chat in `key` may collide with or change: global ones and those of its own project. */
const reachable = (item: StoredItem, key: string): boolean => !derived(item) && ((item.scope ?? 'project') === 'global' || homeKey(item) === key)
const textLimit = (kind: MemoryKind): number => kind === 'checkpoint' ? 6000 : kind === 'note' || kind === 'episode' ? 2000 : 400

function expose(row: StoredItem): MemoryItem {
  const { source: _source, refs: _refs, home: _home, ...item } = row
  return { ...item, scope: row.scope ?? 'project' }
}

function forRecall(row: StoredItem, ctx: MemoryContext) {
  const name = basename(row.source.cwd)
  return { ...expose(row), sourceProject: usableText(name) ? name.slice(0, 96) : undefined, sameWorkspace: cwdKey(row.source.cwd) === cwdKey(ctx.cwd) }
}

function checkVersion(item: StoredItem | undefined, version: unknown): asserts item is StoredItem {
  if (!item || item.version !== version) throw new Error('Memory missing or changed; read again.')
}

function checkTitle(book: Book, title: string, id: string | undefined, key?: string): void {
  const twin = book.items.find(i => (key ? reachable(i, key) : !derived(i)) && i.id !== id && i.title.toLowerCase() === title.toLowerCase())
  if (twin) throw new Error(`Topic exists as ${JSON.stringify({ id: twin.id, version: twin.version })}; update it by id and version instead.`)
}

function sourceOf({ file, sessionId, cwd, projectId }: MemorySource): MemorySource {
  return { file, sessionId, cwd, projectId }
}

function addItem(book: Book, source: MemorySource, entryId: string | null, kind: MemoryKind, fields: Pick<MemoryItem, 'title' | 'text' | 'anchors'>, now: number, extra: Partial<StoredItem> = {}) {
  const item: StoredItem = { id: randomUUID(), version: 1, kind, ...fields, sessionId: source.sessionId, entryId, pinned: false, updatedAt: now, source: sourceOf(source), ...extra }
  book.items.unshift(item)
  if (derived(item)) {
    let count = 0
    book.items = book.items.filter(i => !derived(i) || cwdKey(i.source.cwd) !== cwdKey(source.cwd) || ++count <= 200)
  }
  return item
}

export class ProjectMemory {
  private chain = Promise.resolve()
  private processing = false
  private stopped = false
  private readonly now: () => number
  constructor(private readonly options: Options) { this.now = options.now ?? Date.now }

  private path(project: string): string {
    return join(this.options.root, `${createHash('sha256').update(project).digest('hex')}.json`)
  }

  private async load(legacy?: Map<string, string>): Promise<Book> {
    const file = this.path(GLOBAL_KEY)
    if (existsSync(file)) {
      const book: Book = JSON.parse(await readFile(file, 'utf8'))
      if (book.scope !== 'global' || !Array.isArray(book.items) || !Array.isArray(book.jobs)) throw new Error('Invalid memory file')
      // Jobs from the retired idle summaries carry timers but no compaction; only compactions are processed now.
      const jobs = book.jobs.map(({ covered: _covered, summarized: _summarized, ...job }: MemoryJob & { covered?: string; summarized?: string }) =>
        job.checkpoint ? job : { ...job, due: 0 })
      const snapshots = book.snapshots && typeof book.snapshots === 'object' ? book.snapshots : {}
      return { scope: 'global', enabled: book.enabled === true, epoch: book.epoch, items: book.items, jobs, snapshots }
    }
    const book: Book = { scope: 'global', enabled: false, items: [], jobs: [], epoch: randomUUID(), snapshots: {} }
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
    const sessions = new Map<string, boolean>()
    const visible: StoredItem[] = []
    for (const item of book.items) {
      if (!derived(item)) { visible.push(item); continue }
      const key = `${item.source.sessionId}\n${item.source.file}`
      if (!sessions.has(key)) sessions.set(key, !!await sourcePath(this.options.sessions, item.source))
      if (sessions.get(key)) visible.push(item)
    }
    return visible
  }

  async manage(action?: ProjectMemoryAction): Promise<ProjectMemoryView> {
    if (action && action.action !== 'inspect') {
      await this.transaction(async book => {
        if (action.action === 'configure') {
          if (typeof action.enabled !== 'boolean') throw new Error('Invalid memory setting')
          if (book.enabled !== action.enabled) {
            book.enabled = action.enabled
            book.epoch = randomUUID()
            book.jobs = []
          }
          book.snapshots = {}
          return
        }
        if (action.action === 'promote') {
          const kind = action.kind && WRITABLE.includes(action.kind) ? action.kind : 'note'
          const scope: MemoryScope = action.scope === 'project' ? 'project' : 'global'
          const fields = noteFields({ title: action.title, text: action.text, anchors: action.anchors ?? [] }, textLimit(kind))
          const cwd = action.sourceCwd?.trim() || ''
          const projectId = cwd ? await this.options.resolveProject(cwd) : undefined
          const key = scope === 'global' ? undefined : projectKey({ projectId, cwd })
          checkTitle(book, fields.title, undefined, key)
          const file = action.sourceFile ? relative(this.options.sessions, action.sourceFile) : ''
          const source: MemorySource = { file, sessionId: action.sourceSessionId?.trim() || 'manual-promote', cwd, projectId }
          addItem(book, source, null, kind, fields, this.now(), { scope, ...(scope === 'project' && key ? { home: key } : {}) })
          if (book.items.filter(i => !derived(i)).length > MAX_SAVED) throw new Error('Memory limit reached')
          book.snapshots = {}
          return
        }
        const item = book.items.find(i => i.id === action.id)
        checkVersion(item, action.version)
        if (action.action === 'forget') {
          book.items = book.items.filter(i => i !== item)
          return
        }
        if (action.action !== 'edit' || typeof action.pinned !== 'boolean' || (derived(item) && (action.pinned || action.scope !== undefined)) ||
          (action.scope !== undefined && action.scope !== 'global' && action.scope !== 'project')) throw new Error('Invalid memory change')
        if (derived(item) && !await sourcePath(this.options.sessions, item.source)) throw new Error('Memory source unavailable')
        const { title = item.title, text, anchors = item.anchors, pinned } = action
        const fields = noteFields({ title, text, anchors }, textLimit(item.kind))
        if (!derived(item) && fields.title !== item.title) checkTitle(book, fields.title, item.id, (item.scope ?? 'project') === 'global' ? undefined : homeKey(item))
        // User corrections apply only to the memory copy. Do not reattach superseded quotes on recall.
        if (item.text !== fields.text) delete item.refs
        Object.assign(item, fields, { pinned, version: item.version + 1, updatedAt: this.now() }, action.scope ? { scope: action.scope } : {})
      })
    }
    await this.chain
    const book = await this.load()
    const items = await this.visible(book)
    let statements: string[] | undefined
    let origin: ProjectMemoryView['origin']
    let sourceMissing: boolean | undefined
    if (action?.action === 'inspect') {
      const item = items.find(i => i.id === action.id)
      checkVersion(item, action.version)
      const file = await sourcePath(this.options.sessions, item.source)
      if (!file) sourceMissing = true
      else {
        origin = await memoryOrigin(file, item.source.anchorId ?? item.entryId)
        if (item.refs?.length) statements = (await userEvidence(file, item.refs)).map(s => s.quote)
        checkVersion((await this.load()).items.find(i => i.id === action.id), action.version)
        if (await sourcePath(this.options.sessions, item.source) !== file) throw new Error('Memory source unavailable')
      }
    }
    // An entry is resident when the chats it applies to would actually carry it within the size limit.
    const selections = new Map<string, Set<StoredItem>>()
    const picked = (key: string | undefined): Set<StoredItem> => {
      const id = key ?? ''
      if (!selections.has(id)) selections.set(id, selectProfile(items, key).picked as Set<StoredItem>)
      return selections.get(id)!
    }
    const rows = items.map(i => ({ ...expose(i), sourceCwd: i.source.cwd, sourceProjectId: i.source.projectId,
      resident: !derived(i) && picked(i.scope === 'global' ? undefined : homeKey(i)).has(i) }))
    return { enabled: book.enabled, items: rows, profile: selectProfile(items).text, origin, sourceMissing, statements,
      pending: book.jobs.filter(j => j.checkpoint && j.due > 0 && j.attempts < MAX_ATTEMPTS).length, readOnly: this.options.readonly }
  }

  async begin(cwd: string, sessionId: string, file: string, before: string | null, current: () => boolean, automated = false): Promise<MemoryContext | undefined> {
    if (this.options.readonly || !existsSync(this.path(GLOBAL_KEY))) return
    await this.chain
    const book = await this.load()
    if (!book.enabled || !current()) return
    const projectId = await this.options.resolveProject(cwd)
    if (!current()) return
    // One snapshot per chat and project: rewriting the system prompt mid-chat would append a section patch every time.
    const key = projectKey({ projectId, cwd })
    const saved = book.snapshots[sessionId]
    const profile = saved?.key === key ? saved.text : selectProfile(book.items, key).text
    if (saved?.key !== key) {
      await this.transaction(b => {
        if (!b.enabled || b.epoch !== book.epoch) return
        b.snapshots[sessionId] = { key, text: profile, at: this.now() }
        const old = Object.entries(b.snapshots).sort(([, x], [, y]) => y.at - x.at).slice(MAX_PROFILES)
        for (const [id] of old) delete b.snapshots[id]
      })
      if (!current()) return
    }
    return { projectId, cwd, sessionId, file: relative(this.options.sessions, file), before, epoch: book.epoch, current, record: !automated, profile }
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
      const items = await this.visible(book)
      const item = items.find(i => i.id === id)
      if (action === 'read' && !item) throw new Error('Memory not available')
      const file = item?.refs?.length ? await sourcePath(this.options.sessions, item.source) : undefined
      const statements = file ? await userEvidence(file, item!.refs!) : []
      // Source checks are asynchronous; never return an entry that was edited, forgotten or switched off meanwhile.
      const latest = await this.load()
      this.check(ctx, latest)
      const versions = new Map(latest.items.map(i => [i.id, i.version]))
      const fresh = items.filter(i => versions.get(i.id) === i.version)
      if (action === 'search') {
        return searchMemory(fresh.map(i => forRecall(i, ctx)), typeof input.query === 'string' ? input.query : '', input.page)
      }
      if (!item || !fresh.includes(item)) throw new Error('Memory missing or changed; read again.')
      return { item: forRecall(item, ctx), ...(statements.length ? { historicalUserStatements: statements } : {}) }
    }
    // Host notices and continuations can carry other agents' or external text; only the user's own turns may change memory.
    if (!ctx.record) throw new Error('Memory can only be changed in a turn the user started')
    const key = projectKey(ctx)
    return this.transaction(async book => {
      this.check(ctx, book)
      if (!await sourcePath(this.options.sessions, ctx) || !ctx.current()) throw new Error('Session unavailable')
      const item = id ? book.items.find(i => i.id === id) : undefined
      if (id) {
        checkVersion(item, version)
        if (item.pinned || derived(item)) throw new Error('Protected memory')
        if (!reachable(item, key)) throw new Error('This entry belongs to another project; only the user can change it there')
        if (action === 'forget') {
          book.items = book.items.filter(i => i !== item)
          return { forgotten: id }
        }
      }
      if (action !== 'write') throw new Error('Invalid memory action')
      const kind = (input.kind ?? item?.kind ?? 'note') as MemoryKind
      if (!WRITABLE.includes(kind)) throw new Error('Invalid memory kind')
      if (input.scope !== undefined && input.scope !== 'global' && input.scope !== 'project') throw new Error('Invalid memory scope')
      const fields = noteFields(input, textLimit(kind))
      const scope = (input.scope as MemoryScope | undefined) ?? item?.scope ?? 'project'
      if (!item || fields.title !== item.title) checkTitle(book, fields.title, item?.id, key)
      if (!item) {
        const twin = book.items.find(i => reachable(i, key) && similarText(i.text, fields.text))
        if (twin?.pinned) throw new Error(`Already remembered and locked by the user: ${JSON.stringify(twin.text)}. Nothing to save.`)
        if (twin) throw new Error(`Already remembered as ${JSON.stringify({ id: twin.id, version: twin.version, text: twin.text })}. Update it by id and version only if it changed.`)
      }
      const home = scope === 'project' ? item?.home ?? key : undefined
      if (item) {
        Object.assign(item, fields, { kind, scope, home, version: item.version + 1, updatedAt: this.now(), entryId: leaf, sessionId: ctx.sessionId, source: sourceOf(ctx) })
        return { id: item.id, version: item.version }
      }
      if (book.items.filter(i => !derived(i)).length >= MAX_SAVED) throw new Error('Memory full; update or forget an outdated entry first')
      const added = addItem(book, ctx, leaf, kind, fields, this.now(), { scope, home })
      return { id: added.id, version: added.version }
    })
  }

  async settled(ctx: MemoryContext, end: string, checkpoint?: string): Promise<void> {
    if (!ctx.record || !ctx.current() || end === ctx.before) return
    await this.transaction(book => {
      this.check(ctx, book)
      const prior = book.jobs.find(j => j.sessionId === ctx.sessionId)
      if (prior?.ranges.at(-1)?.end === end && !checkpoint) return
      const job: MemoryJob = prior ?? { sessionId: ctx.sessionId, cwd: ctx.cwd, file: ctx.file, ranges: [], revision: '', attempts: 0, due: 0 }
      // A chat moved to another project keeps its entry ids; follow its new header instead of stalling.
      Object.assign(job, { cwd: ctx.cwd, projectId: ctx.projectId, file: ctx.file })
      const last = job.ranges.at(-1)
      if (last && (last.end === ctx.before || last.before === ctx.before)) last.end = end
      else job.ranges.push({ before: ctx.before, end })
      job.ranges = job.ranges.slice(-512)
      if (checkpoint) {
        job.checkpoint = checkpoint
        job.due = this.now()
        job.attempts = 0
      }
      job.revision = randomUUID()
      book.jobs = [job, ...book.jobs.filter(j => j !== prior)].slice(0, 200)
    })
  }

  async rewind(sessionId: string): Promise<void> {
    await this.removeSource(sessionId)
  }

  /** Drop a chat's checkpoint ranges and the summaries quoting it; saved preferences, corrections and notes stay. */
  async removeSource(sessionId: string): Promise<void> {
    if (this.options.readonly) return
    await this.chain
    const book = await this.load()
    if (!book.items.some(i => i.sessionId === sessionId && derived(i)) && !book.jobs.some(j => j.sessionId === sessionId)) return
    await this.transaction(b => {
      b.jobs = b.jobs.filter(j => j.sessionId !== sessionId)
      b.items = b.items.filter(i => i.sessionId !== sessionId || !derived(i))
    })
  }

  async tick(): Promise<void> {
    if (this.processing || this.options.readonly) return
    this.processing = true
    try {
      if (!existsSync(this.path(GLOBAL_KEY))) return
      const book = await this.load()
      if (!book.enabled) return
      const ready = book.jobs.filter(j => j.checkpoint && j.attempts < MAX_ATTEMPTS && j.due && j.due <= this.now())
      const missing = new Set<string>()
      let done = 0
      for (const job of ready.reverse()) {
        if (this.stopped || done >= 8) break
        const file = await sourcePath(this.options.sessions, job)
        if (!file) { missing.add(job.revision); continue }
        done++
        try { await this.process(book.epoch, job, file) }
        catch {
          await this.transaction(b => {
            const current = b.jobs.find(j => j.revision === job.revision)
            if (current) { current.attempts++; current.due = this.now() + 10 * 60_000 }
          })
        }
      }
      // A trashed chat may come back; wait instead of letting it crowd out every later batch.
      if (missing.size) await this.transaction(b => {
        for (const job of b.jobs) if (missing.has(job.revision)) job.due = this.now() + 10 * 60_000
      })
    } finally { this.processing = false }
  }

  stop(): void { this.stopped = true }

  private async process(epoch: string, job: MemoryJob, file: string): Promise<void> {
    const history = await projectHistory(file, job)
    await this.transaction(b => {
      const current = b.enabled && b.epoch === epoch ? b.jobs.find(j => j.revision === job.revision) : undefined
      if (!current) return
      if (history.checkpoint) {
        b.items = b.items.filter(i => i.sessionId !== job.sessionId || i.kind !== 'checkpoint')
        const title = history.checkpoint.split('\n').map(s => s.replace(/^[#\s*-]+/, '')).find(s => s.length > 12)?.slice(0, 100) || 'Compaction'
        addItem(b, job, job.checkpoint!, 'checkpoint', { title, text: history.checkpoint, anchors: [] }, this.now())
      }
      current.checkpoint = undefined
      current.due = 0
      current.attempts = 0
    })
  }
}
