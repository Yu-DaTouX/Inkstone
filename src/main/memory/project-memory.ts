import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { basename, join, relative } from 'node:path'
import {
  deriveMemoryTitle,
  legacyKindForCategory,
  memoryCategoryOf,
  type MemoryArchivedItem,
  type MemoryCategory,
  type MemoryEvidenceQuote,
  type MemoryEvidenceRef,
  type MemoryItem,
  type MemoryKind,
  type MemoryOrganizeStatus,
  type MemoryProvenance,
  type MemoryScope,
  type ProjectMemoryAction,
  type ProjectMemoryView
} from '../../shared/project-memory'
import { readOptionalText } from '../persisted-document'
import { atomicWriteFile } from '../atomic-write'
import { trackPendingTransaction, trackPendingWrite } from '../shutdown'
import { CandidateStore, type CandidateProposal } from './memory-candidates'
import {
  cwdKey,
  memoryOrigin,
  resolveEvidenceQuotes,
  sourcePath,
  userEvidence,
  verifyUserQuoteInSession,
  type EvidenceRef,
  type MemoryJob,
  type MemorySource
} from './memory-history'
import { noteFields, searchMemory, similarText, usableText } from './memory-index'
import { homeKey, projectKey, selectProfile } from './memory-profile'

const MAX_SAVED = 400
const MAX_PROFILES = 200
const MAX_ARCHIVED = 100
const ARCHIVED_TTL_MS = 30 * 24 * 3600 * 1000
const STALE_MS = 180 * 24 * 3600 * 1000
const HABIT_MAX_CHARS = 200
const GLOBAL_KEY = 'inkstone:global-memory:v1'
const WRITABLE: readonly MemoryKind[] = ['preference', 'correction', 'note']

interface StoredItem extends Omit<MemoryItem, 'scope'> {
  scope?: MemoryScope
  category?: MemoryCategory
  provenance?: MemoryProvenance
  lastMentionedAt?: number
  /** Project the entry belongs to when its scope is 'project'; survives later updates from other chats. */
  home?: string
  source: MemorySource
  refs?: EvidenceRef[]
  evidence?: MemoryEvidenceRef[]
}

interface StoredArchived extends MemoryArchivedItem {
  item: StoredItem
}

interface Snapshot { key: string; text: string; at: number }
interface Book {
  scope: 'global'
  enabled: boolean
  epoch: string
  items: StoredItem[]
  jobs: MemoryJob[]
  /** 替换或删除会话联动忘掉的旧习惯，保留 30 天可恢复 */
  archived?: StoredArchived[]
  /** The resident text each chat started with, so restarts and later saves never rewrite its system prompt. */
  snapshots: Record<string, Snapshot>
}

export interface MemoryContext extends MemorySource {
  epoch: string
  before: string | null
  /** Host-started turns and external-agent turns may search/read but never write directly. */
  record: boolean
  /** 本轮是否已读过网页、外部工具或历史会话；为 true 时新写入降级进「待确认」 */
  tainted?: boolean
  /** 内存态真实用户消息，用于兜底刚发出尚未 flush 到盘的竞态 */
  liveUserMessages?: readonly { entryId?: string; text: string; at?: number }[]
  profile: string
  current: () => boolean
}

interface Options {
  root: string
  sessions: string
  readonly: boolean
  resolveProject: (cwd: string) => Promise<string | undefined>
  onOrganizeNow?: (model?: string) => Promise<void>
  organizeRunning?: () => boolean
  now?: () => number
}

// 压缩摘要不再写入也不在记忆页显示；旧文件里的历史摘要仍标记为 derived
const derived = (item: StoredItem): boolean => item.kind === 'checkpoint' || item.kind === 'episode'
/** Entries a chat in `key` may collide with or change: global ones and those of its own project. */
const reachable = (item: StoredItem, key: string): boolean => !derived(item) && ((item.scope ?? 'project') === 'global' || homeKey(item) === key)
const textLimit = (kind: MemoryKind, existingTextLen = 0): number => {
  if (kind === 'checkpoint') return 6000
  if (kind === 'episode') return 2000
  return existingTextLen > HABIT_MAX_CHARS ? Math.min(2000, existingTextLen + 200) : HABIT_MAX_CHARS
}

function expose(row: StoredItem, now: number): MemoryItem & { category: MemoryCategory; provenance: MemoryProvenance; stale: boolean } {
  const { source: _source, refs: _refs, home: _home, evidence, ...item } = row
  const scope = row.scope ?? 'project'
  const category = memoryCategoryOf({ kind: row.kind, scope, category: row.category })
  const provenance: MemoryProvenance = row.provenance ?? (row.sessionId === 'manual-add' || row.sessionId === 'manual-promote' ? 'manual' : 'explicit')
  const lastAt = row.lastMentionedAt ?? row.updatedAt
  const stale = !derived(row) && now - lastAt >= STALE_MS
  return {
    ...item,
    scope,
    category,
    provenance,
    evidenceCount: evidence?.length ?? (row.entryId ? 1 : 0),
    stale
  }
}

function forRecall(row: StoredItem, ctx: MemoryContext, now: number) {
  const name = basename(row.source.cwd)
  return { ...expose(row, now), sourceProject: usableText(name) ? name.slice(0, 96) : undefined, sameWorkspace: cwdKey(row.source.cwd) === cwdKey(ctx.cwd) }
}

function checkVersion(item: StoredItem | undefined, version: unknown): asserts item is StoredItem {
  if (!item || item.version !== version) throw new Error('Memory missing or changed; read again.')
}

/** The entry an agent turn in `key` asked to change, or a refusal: locked and other projects' entries are the user's alone. */
function changeable(book: Book, id: unknown, version: unknown, key: string): StoredItem {
  const item = book.items.find((i) => i.id === id)
  checkVersion(item, version)
  if (item.pinned || derived(item)) throw new Error('Protected memory')
  if (!reachable(item, key)) throw new Error('This entry belongs to another project; only the user can change it there')
  return item
}

/** An update keeps what it does not mention, and only an explicit `scope: 'global'` widens a project rule to every project. */
function placement(target: StoredItem | undefined, scopeInput?: MemoryScope, categoryInput?: MemoryCategory, kindInput?: MemoryKind): { scope: MemoryScope; category: MemoryCategory; kind: MemoryKind } {
  const targetScope = target ? target.scope ?? 'project' : undefined
  const scope = categoryInput === 'project' ? 'project' : scopeInput ?? targetScope ?? 'global'
  const kept = target?.category === 'project' ? undefined : target?.category
  const kindHint = kindInput ?? target?.kind ?? 'preference'
  const category = memoryCategoryOf({ kind: kindHint, scope, category: categoryInput ?? kept })
  return { scope, category, kind: legacyKindForCategory(category, kindHint) }
}

function checkTitle(book: Book, title: string, id: string | undefined, key?: string): void {
  const twin = book.items.find(i => (key ? reachable(i, key) : !derived(i)) && i.id !== id && i.title.toLowerCase() === title.toLowerCase())
  if (twin) throw new Error(`Topic exists as ${JSON.stringify({ id: twin.id, version: twin.version })}; update it by id and version instead.`)
}

function sourceOf({ file, sessionId, cwd, projectId }: MemorySource): MemorySource {
  return { file, sessionId, cwd, projectId }
}

function addItem(book: Book, source: MemorySource, entryId: string | null, kind: MemoryKind, fields: Pick<MemoryItem, 'title' | 'text' | 'anchors'>, now: number, extra: Partial<StoredItem> = {}) {
  const item: StoredItem = {
    id: randomUUID(),
    version: 1,
    kind,
    ...fields,
    sessionId: source.sessionId,
    entryId,
    pinned: false,
    updatedAt: now,
    lastMentionedAt: now,
    source: sourceOf(source),
    ...extra
  }
  book.items.unshift(item)
  return item
}

function pushArchived(book: Book, item: StoredItem, reason: StoredArchived['reason'], now: number, replacedBy?: string): StoredArchived {
  book.archived ??= []
  const scope = item.scope ?? 'project'
  const record: StoredArchived = {
    id: randomUUID(),
    text: item.text,
    title: item.title,
    kind: item.kind,
    category: memoryCategoryOf({ kind: item.kind, scope, category: item.category }),
    scope,
    provenance: item.provenance,
    reason,
    ...(replacedBy ? { replacedBy } : {}),
    archivedAt: now,
    expiresAt: now + ARCHIVED_TTL_MS,
    item: structuredClone(item)
  }
  book.archived.unshift(record)
  book.archived = book.archived.filter((entry) => entry.expiresAt > now).slice(0, MAX_ARCHIVED)
  return record
}

/** 版本号只增不减：对话里的旧按钮和模型手里的旧版本不能对上恢复出来的另一段内容 */
function restoredVersion(book: Book, id: string): number {
  return Math.max(0, ...[...book.items, ...(book.archived ?? []).map((entry) => entry.item)].filter((i) => i.id === id).map((i) => i.version)) + 1
}

export class ProjectMemory {
  private chain = Promise.resolve()
  /** One accept at a time: the candidate leaves its own file only after the habit is saved. */
  private accepting = Promise.resolve()
  private readonly now: () => number
  readonly candidates: CandidateStore

  constructor(private readonly options: Options) {
    this.now = options.now ?? Date.now
    this.candidates = new CandidateStore({ root: options.root, sessions: options.sessions, readonly: options.readonly, now: this.now })
  }

  private path(project: string): string {
    return join(this.options.root, `${createHash('sha256').update(project).digest('hex')}.json`)
  }

  private async load(legacy?: Map<string, string>, snapshot?: string | null): Promise<Book> {
    const text = snapshot === undefined ? await readOptionalText(this.path(GLOBAL_KEY)) : snapshot
    if (text !== null) {
      const book: Book = JSON.parse(text)
      if (book.scope !== 'global' || !Array.isArray(book.items) || !Array.isArray(book.jobs)) throw new Error('Invalid memory file')
      const snapshots = book.snapshots && typeof book.snapshots === 'object' ? book.snapshots : {}
      const now = this.now()
      const archived = Array.isArray(book.archived) ? book.archived.filter((entry) => entry && entry.expiresAt > now) : []
      return { scope: 'global', enabled: book.enabled === true, epoch: book.epoch, items: book.items, jobs: book.jobs, archived, snapshots }
    }
    const book: Book = { scope: 'global', enabled: false, items: [], jobs: [], archived: [], epoch: randomUUID(), snapshots: {} }
    const names = await readdir(this.options.root).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    for (const name of names) {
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
      const file = this.path(GLOBAL_KEY)
      const snapshot = await trackPendingWrite(readOptionalText(file))
      const book = await trackPendingWrite(this.load(legacy, snapshot))
      const value = await update(book)
      await trackPendingWrite((async () => {
        if (await readOptionalText(file) !== snapshot) throw new Error('Invalid memory file')
        await atomicWriteFile(file, JSON.stringify(book), { createOnly: snapshot === null, strictReplace: true, durable: true })
        for (const [path, raw] of legacy) {
          if (await readFile(path, 'utf8') === raw) {
            await atomicWriteFile(path, JSON.stringify({ migrated: true, project: JSON.parse(raw).project, enabled: false, items: [], jobs: [] }), { strictReplace: true, durable: true })
          }
        }
      })())
      return value
    })
    this.chain = result.then(() => undefined, () => undefined)
    return trackPendingTransaction(result)
  }

  /** 只展示正式习惯，旧压缩摘要/episode 不再显示但保留原文件不删 */
  private visible(book: Book): StoredItem[] {
    return book.items.filter((item) => !derived(item))
  }

  async existingTexts(): Promise<string[]> {
    await this.chain
    const book = await this.load()
    return this.visible(book).map((item) => item.text)
  }

  private async accept(action: Extract<ProjectMemoryAction, { action: 'candidate.accept' }>): Promise<void> {
    const taken = await this.candidates.get(action.id)
    if (!taken) throw new Error('Candidate missing or changed; read again.')
    const finalText = (action.text ?? taken.text).trim()
    const finalScope: MemoryScope = action.scope ?? (action.category ? (action.category === 'project' ? 'project' : 'global') : taken.scope)
    const finalCategory = memoryCategoryOf({ kind: 'preference', scope: finalScope, category: action.category ?? taken.category })
    const kind = legacyKindForCategory(finalCategory)
    const fields = noteFields({ title: deriveMemoryTitle(finalText), text: finalText, anchors: [] }, HABIT_MAX_CHARS)
    await this.transaction(async (book) => {
      const cwd = taken.sourceCwd ?? ''
      const projectId = taken.sourceProjectId ?? (cwd ? await this.options.resolveProject(cwd) : undefined)
      const key = finalScope === 'project' ? (taken.home ?? (cwd || projectId ? projectKey({ projectId, cwd }) : undefined)) : undefined
      const firstRef = taken.evidence[0]
      const source: MemorySource = {
        file: firstRef?.file ?? '',
        sessionId: firstRef?.sessionId ?? 'organized',
        cwd,
        projectId
      }
      const { replaces } = taken
      const twin = book.items.find((i) => replaces
        ? i.id === replaces.id
        : !derived(i) && (i.scope ?? 'project') === finalScope && (finalScope === 'global' || homeKey(i) === key) && similarText(i.text, fields.text))
      if (replaces) {
        checkVersion(twin, replaces.version)
        if (twin.pinned) throw new Error('Protected memory')
      }
      if (twin) {
        pushArchived(book, twin, 'replaced', this.now(), twin.id)
        Object.assign(twin, fields, {
          kind,
          category: finalCategory,
          scope: finalScope,
          home: finalScope === 'project' ? key : undefined,
          provenance: taken.reason === 'organized' ? 'organized' : 'explicit',
          evidence: taken.evidence.slice(0, 5),
          version: twin.version + 1,
          updatedAt: this.now(),
          lastMentionedAt: this.now()
        })
      } else {
        if (book.items.filter((i) => !derived(i)).length >= MAX_SAVED) throw new Error('Memory limit reached')
        addItem(book, source, firstRef?.entryId ?? null, kind, fields, this.now(), {
          scope: finalScope,
          category: finalCategory,
          provenance: taken.reason === 'organized' ? 'organized' : 'explicit',
          evidence: taken.evidence.slice(0, 5),
          ...(finalScope === 'project' && key ? { home: key } : {})
        })
      }
      book.snapshots = {}
    })
    await this.candidates.remove(taken.id)
  }

  async manage(action?: ProjectMemoryAction): Promise<ProjectMemoryView> {
    if (action?.action === 'organize.now') {
      if (this.options.readonly) throw new Error('Read-only profile')
      if (this.options.onOrganizeNow) await this.options.onOrganizeNow(action.model)
    } else if (action?.action === 'candidate.dismiss') {
      await this.candidates.dismiss(action.id)
    } else if (action?.action === 'candidate.accept') {
      const accept = this.accepting.then(() => this.accept(action))
      this.accepting = accept.then(() => undefined, () => undefined)
      await accept
    } else if (action && action.action !== 'inspect') {
      await this.transaction(async (book) => {
        const now = this.now()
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
        if (action.action === 'add') {
          const category: MemoryCategory = action.category
          const scope: MemoryScope = action.scope ?? (category === 'project' ? 'project' : 'global')
          const kind = legacyKindForCategory(category)
          const fields = noteFields({ title: deriveMemoryTitle(action.text), text: action.text, anchors: [] }, HABIT_MAX_CHARS)
          const cwd = action.projectCwd?.trim() || ''
          const projectId = action.projectId?.trim() || (cwd ? await this.options.resolveProject(cwd) : undefined)
          const key = scope === 'project' && (projectId || cwd) ? projectKey({ projectId, cwd }) : undefined
          if (scope === 'project' && !key) throw new Error('Project scope requires a project')
          if (book.items.filter((i) => !derived(i)).length >= MAX_SAVED) throw new Error('Memory limit reached')
          addItem(book, { file: '', sessionId: 'manual-add', cwd, projectId }, null, kind, fields, now, {
            scope,
            category,
            provenance: 'manual',
            pinned: action.pinned === true,
            ...(scope === 'project' && key ? { home: key } : {})
          })
          book.snapshots = {}
          return
        }
        if (action.action === 'promote') {
          const kind = action.kind && WRITABLE.includes(action.kind) ? action.kind : 'note'
          const scope: MemoryScope = action.scope === 'project' ? 'project' : 'global'
          const category = memoryCategoryOf({ kind, scope })
          const fields = noteFields({ title: action.title, text: action.text, anchors: action.anchors ?? [] }, HABIT_MAX_CHARS)
          const cwd = action.sourceCwd?.trim() || ''
          const projectId = cwd ? await this.options.resolveProject(cwd) : undefined
          const key = scope === 'global' ? undefined : projectKey({ projectId, cwd })
          checkTitle(book, fields.title, undefined, key)
          const file = action.sourceFile ? relative(this.options.sessions, action.sourceFile) : ''
          const source: MemorySource = { file, sessionId: action.sourceSessionId?.trim() || 'manual-promote', cwd, projectId }
          addItem(book, source, null, kind, fields, now, {
            scope,
            category,
            provenance: 'manual',
            ...(scope === 'project' && key ? { home: key } : {})
          })
          if (book.items.filter((i) => !derived(i)).length > MAX_SAVED) throw new Error('Memory limit reached')
          book.snapshots = {}
          return
        }
        if (action.action === 'undo') {
          const item = book.items.find((i) => i.id === action.id)
          if (!item) return
          if (action.version !== undefined) checkVersion(item, action.version)
          if (item.pinned || derived(item)) throw new Error('Protected memory')
          const version = restoredVersion(book, item.id)
          book.items = book.items.filter((i) => i !== item)
          // 如果该条目刚刚替换过旧版本，优先把最近被替换的旧版本自动还原
          const replaced = (book.archived ?? []).find((a) => a.reason === 'replaced' && a.replacedBy === item.id && a.expiresAt > now)
          // 改写过的条目，旧说法已过期清掉：撤了就新旧两条都没了
          if (!replaced && action.version !== undefined && item.version > 1) throw new Error('Archived memory expired or missing')
          if (replaced) {
            book.archived = (book.archived ?? []).filter((a) => a.id !== replaced.id)
            book.items.unshift({ ...replaced.item, version, updatedAt: now })
          }
          book.snapshots = {}
          return
        }
        if (action.action === 'restore') {
          const archived = (book.archived ?? []).find((a) => a.id === action.archivedId && a.expiresAt > now)
          if (!archived) throw new Error('Archived memory expired or missing')
          const version = restoredVersion(book, archived.item.id)
          book.archived = (book.archived ?? []).filter((a) => a.id !== archived.id)
          const existing = archived.replacedBy ? book.items.find((i) => i.id === archived.replacedBy) : book.items.find((i) => i.id === archived.item.id)
          if (existing) {
            pushArchived(book, existing, 'replaced', now, existing.id)
            Object.assign(existing, {
              text: archived.item.text,
              title: archived.item.title,
              kind: archived.item.kind,
              category: archived.category,
              scope: archived.scope,
              home: archived.scope === 'project' ? homeKey(archived.item) : undefined,
              source: archived.item.source,
              sessionId: archived.item.sessionId,
              entryId: archived.item.entryId,
              provenance: archived.item.provenance,
              evidence: archived.item.evidence,
              refs: archived.item.refs,
              version: existing.version + 1,
              updatedAt: now,
              lastMentionedAt: now
            })
          } else {
            book.items.unshift({ ...archived.item, version, updatedAt: now, lastMentionedAt: now })
          }
          book.snapshots = {}
          return
        }
        const item = book.items.find((i) => i.id === action.id)
        checkVersion(item, action.version)
        if (action.action === 'forget') {
          pushArchived(book, item, 'forgotten', now)
          book.items = book.items.filter((i) => i !== item)
          book.snapshots = {}
          return
        }
        if (action.action !== 'edit' || typeof action.pinned !== 'boolean' || (derived(item) && (action.pinned || action.scope !== undefined)) ||
          (action.scope !== undefined && action.scope !== 'global' && action.scope !== 'project')) throw new Error('Invalid memory change')
        const nextCategory = action.category ?? memoryCategoryOf({ kind: item.kind, scope: action.scope ?? item.scope, category: item.category })
        const nextScope: MemoryScope = action.scope ?? (nextCategory === 'project' ? 'project' : 'global')
        const nextKind = derived(item) ? item.kind : legacyKindForCategory(nextCategory, item.kind)
        const { title = deriveMemoryTitle(action.text, item.title), text, anchors = item.anchors, pinned } = action
        const fields = noteFields({ title, text, anchors }, textLimit(nextKind, item.text.length))
        if (item.text !== fields.text) {
          pushArchived(book, item, 'replaced', now, item.id)
          delete item.refs
        }
        let nextHome = item.home
        if (nextScope === 'project') {
          if (action.projectId || action.projectCwd) {
            const cwd = action.projectCwd?.trim() || item.source.cwd
            const projectId = action.projectId?.trim() || (cwd ? await this.options.resolveProject(cwd) : item.source.projectId)
            if (!projectId && !cwd) throw new Error('Project scope requires a project')
            nextHome = projectKey({ projectId, cwd })
            item.source = { ...item.source, cwd, projectId }
          } else if (!nextHome) {
            if (!item.source.projectId && !item.source.cwd.trim()) throw new Error('Project scope requires a project')
            nextHome = projectKey(item.source)
          }
        } else {
          nextHome = undefined
        }
        Object.assign(item, fields, {
          kind: nextKind,
          category: nextCategory,
          scope: nextScope,
          home: nextHome,
          pinned,
          version: item.version + 1,
          updatedAt: now,
          lastMentionedAt: now
        })
        book.snapshots = {}
      })
    }

    await this.chain
    const now = this.now()
    const book = await this.load()
    const items = this.visible(book)
    let statements: string[] | undefined
    let evidenceQuotes: MemoryEvidenceQuote[] | undefined
    let origin: ProjectMemoryView['origin']
    let sourceMissing: boolean | undefined

    if (action?.action === 'inspect') {
      const item = items.find((i) => i.id === action.id)
      checkVersion(item, action.version)
      if (item.evidence?.length) {
        evidenceQuotes = await resolveEvidenceQuotes(this.options.sessions, item.evidence)
      }
      const file = await sourcePath(this.options.sessions, item.source)
      if (!file) sourceMissing = !evidenceQuotes?.length
      else {
        origin = await memoryOrigin(file, item.source.anchorId ?? item.entryId)
        if (item.refs?.length) statements = (await userEvidence(file, item.refs)).map((s) => s.quote)
        checkVersion((await this.load()).items.find((i) => i.id === action.id), action.version)
        if (await sourcePath(this.options.sessions, item.source) !== file) throw new Error('Memory source unavailable')
      }
    }

    const selections = new Map<string, Set<StoredItem>>()
    const picked = (key: string | undefined): Set<StoredItem> => {
      const id = key ?? ''
      if (!selections.has(id)) selections.set(id, selectProfile(items, key).picked as Set<StoredItem>)
      return selections.get(id)!
    }
    const rows = items.map((i) => {
      const exposed = expose(i, now)
      return {
        ...exposed,
        sourceCwd: i.source.cwd,
        sourceProjectId: i.source.projectId,
        resident: picked(exposed.scope === 'global' ? undefined : homeKey(i)).has(i)
      }
    })
    // 过滤掉原条目已不存在、版本已变或已锁定的失效 replaces 候选，避免变成无法采纳的僵尸项占名额
    const { visible: rawCandidates, staleIds } = await this.candidates.listVisible((c) => {
      if (!c.replaces) return true
      const target = items.find((i) => i.id === c.replaces!.id && i.version === c.replaces!.version)
      return !!target && !target.pinned
    })
    if (staleIds.length && !this.options.readonly) {
      await this.candidates.removeMany(staleIds).catch(() => undefined)
    }
    const candidates = rawCandidates.map((c) => {
      if (!c.replaces) return c
      const { id, version } = c.replaces
      return { ...c, replaces: { id, version, text: items.find((i) => i.id === id && i.version === version)?.text } }
    })
    const organizeStatus = await this.candidates.status()
    const organize: MemoryOrganizeStatus = {
      ...organizeStatus,
      running: this.options.organizeRunning?.() ?? false
    }
    const archived: MemoryArchivedItem[] = (book.archived ?? [])
      .filter((entry) => entry.expiresAt > now)
      .slice(0, 20)
      .map(({ item: _item, ...rest }) => rest)

    return {
      enabled: book.enabled,
      items: rows,
      candidates,
      archived,
      profile: selectProfile(items).text,
      origin,
      sourceMissing,
      statements,
      evidenceQuotes,
      pending: candidates.length,
      readOnly: this.options.readonly,
      organize
    }
  }

  async begin(cwd: string, sessionId: string, file: string, before: string | null, current: () => boolean, automated = false): Promise<MemoryContext | undefined> {
    if (this.options.readonly || !existsSync(this.path(GLOBAL_KEY))) return
    await this.chain
    const book = await this.load()
    if (!book.enabled || !current()) return
    const projectId = await this.options.resolveProject(cwd)
    if (!current()) return
    // 会话首轮定下常驻内容，中途不变以保护 Prompt Cache
    const key = projectKey({ projectId, cwd })
    const saved = book.snapshots[sessionId]
    const profile = saved?.key === key ? saved.text : selectProfile(this.visible(book), key).text
    if (saved?.key !== key) {
      await this.transaction((b) => {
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
    const now = this.now()
    if (action === 'read' || action === 'search') {
      await this.chain
      const book = await this.load()
      this.check(ctx, book)
      const items = this.visible(book)
      const item = items.find((i) => i.id === id)
      if (action === 'read' && !item) throw new Error('Memory not available')
      const quotes = item?.evidence?.length ? await resolveEvidenceQuotes(this.options.sessions, item.evidence) : []
      const file = !quotes.length && item?.refs?.length ? await sourcePath(this.options.sessions, item.source) : undefined
      const statements = quotes.length
        ? quotes.map((q) => ({ entryId: q.entryId, quote: q.quote }))
        : file ? await userEvidence(file, item!.refs!) : []
      const latest = await this.load()
      this.check(ctx, latest)
      const versions = new Map(latest.items.map((i) => [i.id, i.version]))
      const fresh = items.filter((i) => versions.get(i.id) === i.version)
      if (action === 'search') {
        return searchMemory(fresh.map((i) => forRecall(i, ctx, now)), typeof input.query === 'string' ? input.query : '', input.page)
      }
      if (!item || !fresh.includes(item)) throw new Error('Memory missing or changed; read again.')
      return { item: forRecall(item, ctx, now), ...(statements.length ? { historicalUserStatements: statements } : {}) }
    }

    // 外部 Agent 回合与宿主自动回合不允许直接改记忆
    if (!ctx.record) throw new Error('Memory can only be changed in a turn the user started')
    const key = projectKey(ctx)

    // 先验证当前会话文件并核对用户原话（仅 write 强制核对原话）
    const sessionFile = await sourcePath(this.options.sessions, ctx)
    if (!sessionFile || !ctx.current()) throw new Error('Session unavailable')

    if (action === 'forget') {
      if (ctx.tainted) {
        throw new Error('This turn read external content, so nothing was forgotten. Ask the user to repeat the request in a new message, or to remove the entry in Settings → Memory.')
      }
      return this.transaction((book) => {
        this.check(ctx, book)
        const item = changeable(book, id, version, key)
        pushArchived(book, item, 'forgotten', now)
        book.items = book.items.filter((i) => i !== item)
        return { forgotten: id }
      })
    }

    if (action !== 'write') throw new Error('Invalid memory action')

    const rawQuote = typeof input.quote === 'string' ? input.quote.trim() : ''
    if (!rawQuote) {
      throw new Error('Missing quote: include the exact user statement from this turn to save a habit.')
    }
    const verified = await verifyUserQuoteInSession(sessionFile, rawQuote, {
      leafId: leaf,
      recentUserLimit: 3,
      liveUserMessages: ctx.liveUserMessages
    })
    if (!verified) {
      throw new Error('Quote did not match any recent statement from the user in this session; memory was not saved.')
    }

    const rawText = typeof input.text === 'string' ? input.text.trim() : ''
    const rawTitle = typeof input.title === 'string' && input.title.trim() ? input.title.trim() : deriveMemoryTitle(rawText)
    const rawCategory = input.category as MemoryCategory | undefined
    if (rawCategory !== undefined && rawCategory !== 'workflow' && rawCategory !== 'profile' && rawCategory !== 'project') {
      throw new Error('Invalid memory category')
    }
    if (input.scope !== undefined && input.scope !== 'global' && input.scope !== 'project') {
      throw new Error('Invalid memory scope')
    }
    const kindInput = input.kind as MemoryKind | undefined
    if (kindInput !== undefined && !WRITABLE.includes(kindInput)) throw new Error('Invalid memory kind')
    await this.chain
    const saved = await this.load()
    this.check(ctx, saved)
    const target = id ? changeable(saved, id, version, key) : undefined
    const { scope, category, kind } = placement(target, input.scope as MemoryScope | undefined, rawCategory, kindInput)
    const fields = noteFields({ title: rawTitle, text: rawText, anchors: input.anchors ?? [] }, HABIT_MAX_CHARS)

    const evidenceRef: MemoryEvidenceRef = {
      sessionId: ctx.sessionId,
      file: ctx.file,
      entryId: verified.entryId || leaf || '',
      at: verified.at || now,
      digest: verified.digest
    }

    // 若本轮已经读过网页或外部工具内容，新增和修改都降级进「待确认」，不直接生效
    if (ctx.tainted) {
      const existing = saved.items.filter((item) => reachable(item, key) && item !== target).map((item) => item.text)
      const proposal: CandidateProposal = {
        text: fields.text,
        category,
        scope,
        ...(scope === 'project' ? { home: key } : {}),
        sourceCwd: ctx.cwd,
        sourceProjectId: ctx.projectId,
        reason: 'tainted_explicit',
        ...(target ? { replaces: { id: target.id, version: target.version } } : {}),
        evidence: [evidenceRef]
      }
      const res = await this.candidates.propose([proposal], existing)
      const candidate = res.added[0] ?? res.updated[0]
      if (!candidate) throw new Error('Nothing was saved: a similar habit is already remembered, or the user ignored this one before.')
      return {
        queued: true,
        candidateId: candidate.id,
        text: fields.text,
        category,
        scope,
        message: 'Queued for user confirmation because this turn read external content.'
      }
    }

    let duplicateError: Error | undefined
    const outcome = await this.transaction(async (book) => {
      this.check(ctx, book)
      if (!ctx.current()) throw new Error('Session unavailable')
      const item = id ? changeable(book, id, version, key) : undefined
      if (!item) {
        const twin = book.items.find((i) => reachable(i, key) && similarText(i.text, fields.text))
        if (twin?.pinned) throw new Error(`Already remembered and locked by the user: ${JSON.stringify(twin.text)}. Nothing to save.`)
        if (twin) {
          // 同义习惯再次提到：更新最近提及时间并补加不重复的依据，正常提交落盘后再抛提示
          twin.lastMentionedAt = now
          const prev = twin.evidence ?? []
          if (!prev.some((e) => e.sessionId === evidenceRef.sessionId && e.entryId === evidenceRef.entryId)) {
            twin.evidence = [...prev, evidenceRef].slice(-5)
          }
          duplicateError = new Error(`Already remembered as ${JSON.stringify({ id: twin.id, version: twin.version, text: twin.text })}. Update it by id and version only if it changed.`)
          return null
        }
      }
      const home = scope === 'project' ? key : undefined
      if (item) {
        // 改主意替换：保留旧版 30 天可恢复
        const archived = pushArchived(book, item, 'replaced', now, item.id)
        const nextEvidence = [...(item.evidence ?? []), evidenceRef].slice(-5)
        Object.assign(item, fields, {
          kind,
          category,
          scope,
          home,
          provenance: 'explicit' as MemoryProvenance,
          evidence: nextEvidence,
          version: item.version + 1,
          updatedAt: now,
          lastMentionedAt: now,
          entryId: evidenceRef.entryId || leaf,
          sessionId: ctx.sessionId,
          source: sourceOf(ctx)
        })
        return { id: item.id, version: item.version, text: item.text, category, scope, replacedArchivedId: archived.id }
      }
      if (book.items.filter((i) => !derived(i)).length >= MAX_SAVED) throw new Error('Memory full; update or forget an outdated entry first')
      const added = addItem(book, ctx, evidenceRef.entryId || leaf, kind, fields, now, {
        scope,
        category,
        provenance: 'explicit',
        evidence: [evidenceRef],
        home
      })
      return { id: added.id, version: added.version, text: added.text, category, scope }
    })
    if (duplicateError) throw duplicateError
    return outcome!
  }

  /** 找出仅依赖指定会话集合作为依据的已生效习惯，供删除会话时让用户勾选是否连带忘掉 */
  async exclusiveItemsForSessions(sessionIds: ReadonlySet<string>): Promise<Array<{ id: string; text: string }>> {
    if (!sessionIds.size) return []
    await this.chain
    const book = await this.load()
    const out: Array<{ id: string; text: string }> = []
    for (const item of this.visible(book)) {
      if (item.provenance === 'manual') continue
      const refs = item.evidence?.length ? item.evidence.map((e) => e.sessionId) : item.sessionId ? [item.sessionId] : []
      if (!refs.length) continue
      if (refs.every((sid) => sessionIds.has(sid))) {
        out.push({ id: item.id, text: item.text })
      }
    }
    return out
  }

  /** 删会话连带软删习惯（30 天可恢复，且返回 archivedIds 供删会话撤销令牌同步还原） */
  async softForgetByIds(ids: readonly string[]): Promise<string[]> {
    if (!ids.length || this.options.readonly) return []
    const wanted = new Set(ids)
    return this.transaction((book) => {
      const now = this.now()
      const archivedIds: string[] = []
      const kept: StoredItem[] = []
      for (const item of book.items) {
        if (!derived(item) && wanted.has(item.id)) {
          const rec = pushArchived(book, item, 'deleted_session', now)
          archivedIds.push(rec.id)
        } else {
          kept.push(item)
        }
      }
      if (archivedIds.length) {
        book.items = kept
        book.snapshots = {}
      }
      return archivedIds
    })
  }

  /** 撤销删除会话时，同步恢复连带软删的习惯 */
  async restoreSoftForgotten(archivedIds: readonly string[]): Promise<void> {
    if (!archivedIds.length || this.options.readonly) return
    const wanted = new Set(archivedIds)
    await this.transaction((book) => {
      const now = this.now()
      const rest: StoredArchived[] = []
      let changed = false
      for (const rec of book.archived ?? []) {
        if (wanted.has(rec.id) && rec.expiresAt > now) {
          if (!book.items.some((i) => i.id === rec.item.id)) {
            book.items.unshift({ ...rec.item, version: rec.item.version + 1, updatedAt: now })
          }
          changed = true
        } else {
          rest.push(rec)
        }
      }
      if (changed) {
        book.archived = rest
        book.snapshots = {}
      }
    })
  }

  /** 压缩摘要不再写入记忆；保留空操作签名避免破坏宿主生命周期调用 */
  async settled(_ctx: MemoryContext, _end: string, _checkpoint?: string): Promise<void> {
    return
  }

  async rewind(_sessionId: string): Promise<void> {
    return
  }

  /** 删除会话默认保留习惯；只清理旧版残留压缩队列，不误删正式习惯 */
  async removeSource(sessionId: string): Promise<void> {
    if (this.options.readonly) return
    await this.chain
    const book = await this.load()
    if (!book.jobs.some((j) => j.sessionId === sessionId)) return
    await this.transaction((b) => {
      b.jobs = b.jobs.filter((j) => j.sessionId !== sessionId)
    })
  }

  async tick(): Promise<void> {
    return
  }

  stop(): void {
    return
  }
}
