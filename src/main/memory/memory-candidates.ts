import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { MemoryCandidate, MemoryCategory, MemoryEvidenceRef, MemoryOrganizeStatus, MemoryScope } from '../../shared/project-memory'
import { atomicWriteFile } from '../atomic-write'
import { trackPendingTransaction, trackPendingWrite } from '../shutdown'
import { backupCorruptFile, parsePersistedDocument } from '../persisted-document'
import { resolveEvidenceQuotes } from './memory-history'
import { similarText, usableText } from './memory-index'

export const CANDIDATES_FILENAME = 'candidates.json'
export const CANDIDATE_TTL_MS = 30 * 24 * 3600 * 1000
export const MAX_VISIBLE_CANDIDATES = 5
export const ORGANIZE_MIN_SESSIONS = 3
export const ORGANIZE_MIN_DAYS = 2
const MAX_EVIDENCE = 5
const MAX_DISMISSED = 200

export interface StoredCandidate {
  id: string
  text: string
  category: MemoryCategory
  scope: MemoryScope
  home?: string
  sourceCwd?: string
  sourceProjectId?: string
  reason: 'organized' | 'tainted_explicit'
  replaces?: { id: string; version: number }
  evidence: MemoryEvidenceRef[]
  createdAt: number
  expiresAt: number
}

export interface DismissedCandidate {
  text: string
  at: number
}

export interface CandidateStoreFile {
  version: 1
  candidates: StoredCandidate[]
  dismissed: DismissedCandidate[]
  lastRunAt?: number
  lastRunDay?: string
  lastError?: string
  lastSkippedReason?: string
}

export interface CandidateProposal {
  text: string
  category: MemoryCategory
  scope: MemoryScope
  home?: string
  sourceCwd?: string
  sourceProjectId?: string
  reason: 'organized' | 'tainted_explicit'
  replaces?: { id: string; version: number }
  evidence: MemoryEvidenceRef[]
}

export function localDayKey(now: number): string {
  const d = new Date(now)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function meetsOrganizedThreshold(evidence: readonly MemoryEvidenceRef[]): boolean {
  const sessions = new Set<string>()
  const days = new Set<string>()
  for (const ref of evidence) {
    if (!ref.sessionId || !ref.entryId) continue
    sessions.add(ref.sessionId)
    if (ref.at > 0) days.add(localDayKey(ref.at))
  }
  return sessions.size >= ORGANIZE_MIN_SESSIONS && days.size >= ORGANIZE_MIN_DAYS
}

function dedupeEvidence(list: readonly MemoryEvidenceRef[]): MemoryEvidenceRef[] {
  const seen = new Set<string>()
  const out: MemoryEvidenceRef[] = []
  for (const ref of list) {
    const key = `${ref.sessionId}\u0000${ref.entryId}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(ref)
  }
  return out
}

/** 每个会话先留一条再补满：同一会话的多句原话不能把别的会话挤掉 */
function capEvidence(list: readonly MemoryEvidenceRef[]): MemoryEvidenceRef[] {
  const firsts = list.filter((ref, i) => list.findIndex((other) => other.sessionId === ref.sessionId) === i)
  return [...firsts, ...list.filter((ref) => !firsts.includes(ref))].slice(0, MAX_EVIDENCE)
}

/** 归属不同的候选措辞相同也不能合并：采纳后各管各的项目 */
function samePlace(saved: StoredCandidate, next: CandidateProposal): boolean {
  return saved.scope === next.scope && saved.home === next.home
}

export class CandidateStore {
  private chain = Promise.resolve()
  private readonly file: string
  private readonly now: () => number

  constructor(private readonly options: { root: string; sessions: string; readonly: boolean; now?: () => number }) {
    this.file = join(options.root, CANDIDATES_FILENAME)
    this.now = options.now ?? Date.now
  }

  private async loadRaw(forWrite = false): Promise<CandidateStoreFile> {
    let text: string
    try {
      text = await readFile(this.file, 'utf8')
    } catch (error) {
      if (forWrite && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return { version: 1, candidates: [], dismissed: [] }
    }
    try {
      const parsed = parsePersistedDocument(text, { candidates: 'array', dismissed: 'array' }) as Partial<CandidateStoreFile>
      return {
        version: 1,
        candidates: Array.isArray(parsed.candidates) ? parsed.candidates : [],
        dismissed: Array.isArray(parsed.dismissed) ? parsed.dismissed : [],
        ...(typeof parsed.lastRunAt === 'number' ? { lastRunAt: parsed.lastRunAt } : {}),
        ...(typeof parsed.lastRunDay === 'string' ? { lastRunDay: parsed.lastRunDay } : {}),
        ...(typeof parsed.lastError === 'string' ? { lastError: parsed.lastError } : {}),
        ...(typeof parsed.lastSkippedReason === 'string' ? { lastSkippedReason: parsed.lastSkippedReason } : {})
      }
    } catch {
      if (forWrite) await backupCorruptFile(this.file)
      return { version: 1, candidates: [], dismissed: [] }
    }
  }

  private prune(state: CandidateStoreFile): boolean {
    const now = this.now()
    const before = state.candidates.length
    state.candidates = state.candidates.filter((c) => c.expiresAt > now && c.evidence.length > 0)
    if (state.dismissed.length > MAX_DISMISSED) state.dismissed = state.dismissed.slice(-MAX_DISMISSED)
    return state.candidates.length !== before
  }

  private transaction<T>(update: (state: CandidateStoreFile) => Promise<T> | T): Promise<T> {
    const result = this.chain.then(async () => {
      if (this.options.readonly) throw new Error('Read-only profile')
      const state = await trackPendingWrite(this.loadRaw(true))
      this.prune(state)
      const value = await update(state)
      await trackPendingWrite(atomicWriteFile(this.file, JSON.stringify(state), { strictReplace: true, durable: true }))
      return value
    })
    this.chain = result.then(() => undefined, () => undefined)
    return trackPendingTransaction(result)
  }

  async status(): Promise<MemoryOrganizeStatus> {
    await this.chain
    const state = await this.loadRaw()
    return {
      running: false,
      ...(state.lastRunAt !== undefined ? { lastRunAt: state.lastRunAt } : {}),
      ...(state.lastRunDay !== undefined ? { lastRunDay: state.lastRunDay } : {}),
      ...(state.lastError !== undefined ? { lastError: state.lastError } : {}),
      ...(state.lastSkippedReason !== undefined ? { lastSkippedReason: state.lastSkippedReason } : {})
    }
  }

  async recordRun(patch: { ran?: boolean; attempted?: boolean; error?: string; skippedReason?: string }): Promise<void> {
    await this.transaction((state) => {
      const now = this.now()
      // lastRunDay 管每日次数，lastRunAt 管哪些消息算新增：只是试过不能推进后者，否则失败那天的消息会被漏掉
      if (patch.ran) state.lastRunAt = now
      if (patch.ran || patch.attempted) state.lastRunDay = localDayKey(now)
      if (patch.error !== undefined) state.lastError = patch.error || undefined
      else if (patch.ran) delete state.lastError
      if (patch.skippedReason !== undefined) state.lastSkippedReason = patch.skippedReason || undefined
      else if (patch.ran || patch.attempted) delete state.lastSkippedReason
    })
  }

  async propose(proposals: readonly CandidateProposal[], existingTexts: readonly string[]): Promise<{ added: StoredCandidate[]; updated: StoredCandidate[] }> {
    if (!proposals.length) return { added: [], updated: [] }
    return this.transaction((state) => {
      const now = this.now()
      const added: StoredCandidate[] = []
      const updated: StoredCandidate[] = []
      for (const raw of proposals) {
        const text = raw.text.replace(/\s+/g, ' ').trim()
        if (!usableText(text) || Array.from(text).length > 200) continue
        const evidence = dedupeEvidence(raw.evidence)
        if (!evidence.length) continue
        if (raw.reason === 'organized' && !meetsOrganizedThreshold(evidence)) continue
        if (existingTexts.some((t) => similarText(t, text))) continue
        if (state.dismissed.some((d) => similarText(d.text, text))) continue

        // 对同一条目的多次修改只留最后一次；它与普通候选即使文字相近也不合并，否则会丢掉要替换谁
        const dup = state.candidates.find((c) => (raw.replaces ? c.replaces?.id === raw.replaces.id : !c.replaces && samePlace(c, raw) && similarText(c.text, text)))
        if (dup && !raw.replaces) {
          // 文字相近也可能意思相反（要 / 不要），用户刚说的那句为准
          if (raw.reason === 'tainted_explicit') dup.text = text
          dup.evidence = capEvidence(dedupeEvidence([...dup.evidence, ...evidence]))
          dup.expiresAt = now + CANDIDATE_TTL_MS
          updated.push(dup)
          continue
        }
        if (dup) state.candidates = state.candidates.filter((c) => c !== dup)
        const entry: StoredCandidate = {
          id: randomUUID(),
          text,
          category: raw.category,
          scope: raw.scope,
          ...(raw.home ? { home: raw.home } : {}),
          ...(raw.sourceCwd ? { sourceCwd: raw.sourceCwd } : {}),
          ...(raw.sourceProjectId ? { sourceProjectId: raw.sourceProjectId } : {}),
          reason: raw.reason,
          ...(raw.replaces ? { replaces: raw.replaces } : {}),
          evidence: capEvidence(evidence),
          createdAt: now,
          expiresAt: now + CANDIDATE_TTL_MS
        }
        state.candidates.unshift(entry)
        added.push(entry)
      }
      // 优先保留最新与证据更充分的候选，后台最多保存 30 条，展示时截断为 5 条
      state.candidates.sort((a, b) => (b.reason === 'tainted_explicit' ? 1 : 0) - (a.reason === 'tainted_explicit' ? 1 : 0) || b.evidence.length - a.evidence.length || b.createdAt - a.createdAt)
      state.candidates = state.candidates.slice(0, 30)
      return { added, updated }
    })
  }

  async get(id: string): Promise<StoredCandidate | undefined> {
    await this.chain
    const now = this.now()
    return (await this.loadRaw()).candidates.find((c) => c.id === id && c.expiresAt > now)
  }

  async remove(id: string): Promise<void> {
    await this.removeMany([id])
  }

  /** 无黑名单静默清理（用于采纳完成或原目标已变化/锁定的失效 replaces 候选） */
  async removeMany(ids: readonly string[]): Promise<void> {
    if (!ids.length || this.options.readonly) return
    const drop = new Set(ids)
    await this.transaction((state) => {
      const next = state.candidates.filter((c) => !drop.has(c.id))
      if (next.length !== state.candidates.length) state.candidates = next
    })
  }

  async dismiss(id: string): Promise<boolean> {
    return this.transaction((state) => {
      const idx = state.candidates.findIndex((c) => c.id === id)
      if (idx < 0) return false
      const [item] = state.candidates.splice(idx, 1)
      if (!state.dismissed.some((d) => similarText(d.text, item.text))) {
        state.dismissed.push({ text: item.text, at: this.now() })
      }
      return true
    })
  }

  async listVisible(accept?: (candidate: StoredCandidate) => boolean): Promise<{ visible: MemoryCandidate[]; staleIds: string[] }> {
    await this.chain
    const state = await this.loadRaw()
    const now = this.now()
    const staleIds: string[] = []
    const eligible: StoredCandidate[] = []
    for (const c of state.candidates) {
      if (c.expiresAt <= now || c.evidence.length === 0) continue
      if (accept && !accept(c)) {
        staleIds.push(c.id)
        continue
      }
      eligible.push(c)
    }
    const live = eligible.slice(0, MAX_VISIBLE_CANDIDATES)
    const out: MemoryCandidate[] = []
    for (const item of live) {
      const quotes = await resolveEvidenceQuotes(this.options.sessions, item.evidence)
      const sessionIds = new Set(item.evidence.map((e) => e.sessionId))
      out.push({
        id: item.id,
        text: item.text,
        category: item.category,
        scope: item.scope,
        ...(item.sourceCwd ? { sourceCwd: item.sourceCwd } : {}),
        ...(item.sourceProjectId ? { sourceProjectId: item.sourceProjectId } : {}),
        reason: item.reason,
        ...(item.replaces ? { replaces: item.replaces } : {}),
        sessionCount: sessionIds.size,
        evidence: quotes,
        createdAt: item.createdAt,
        expiresAt: item.expiresAt
      })
    }
    return { visible: out, staleIds }
  }

  async countVisible(): Promise<number> {
    await this.chain
    const state = await this.loadRaw()
    const now = this.now()
    return Math.min(MAX_VISIBLE_CANDIDATES, state.candidates.filter((c) => c.expiresAt > now && c.evidence.length > 0).length)
  }
}
