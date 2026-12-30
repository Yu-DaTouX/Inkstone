export type MemoryKind = 'note' | 'preference' | 'correction' | 'checkpoint' | 'episode'
export type MemoryScope = 'global' | 'project'
/** 新版三大分组：做事方式 / 背景与爱好 / 项目约定 */
export type MemoryCategory = 'workflow' | 'profile' | 'project'
/** 习惯来历：当场说的 / 整理出来的 / 手动加的 */
export type MemoryProvenance = 'explicit' | 'organized' | 'manual'

export interface MemoryEvidenceRef {
  sessionId: string
  file: string
  entryId: string
  at: number
  digest: string
}

export interface MemoryEvidenceQuote {
  sessionId: string
  entryId: string
  at: number
  quote: string
  sessionTitle?: string
}

export interface MemoryItem {
  id: string
  version: number
  kind: MemoryKind
  category?: MemoryCategory
  provenance?: MemoryProvenance
  title: string
  text: string
  anchors: string[]
  updatedAt: number
  lastMentionedAt?: number
  sessionId: string
  entryId: string | null
  pinned: boolean
  scope: MemoryScope
  model?: string
  evidenceCount?: number
  stale?: boolean
}

export interface MemoryArchivedItem {
  id: string
  text: string
  title: string
  kind: MemoryKind
  category: MemoryCategory
  scope: MemoryScope
  provenance?: MemoryProvenance
  reason: 'replaced' | 'deleted_session' | 'forgotten'
  replacedBy?: string
  archivedAt: number
  expiresAt: number
}

export interface MemoryCandidate {
  id: string
  text: string
  category: MemoryCategory
  scope: MemoryScope
  sourceCwd?: string
  sourceProjectId?: string
  reason: 'organized' | 'tainted_explicit'
  /** 采纳后会替换掉的已有条目；text 缺失说明那条已经变了，不能再采纳 */
  replaces?: { id: string; version: number; text?: string }
  sessionCount: number
  evidence: MemoryEvidenceQuote[]
  createdAt: number
  expiresAt: number
}

export interface MemoryOrigin {
  file: string
  entryId?: string
  excerpt?: string
  sessionTitle?: string
}

export interface MemoryOrganizeStatus {
  running: boolean
  lastRunAt?: number
  lastRunDay?: string
  lastError?: string
  lastSkippedReason?: string
}

export interface ProjectMemoryView {
  enabled: boolean
  items: (MemoryItem & {
    category: MemoryCategory
    provenance: MemoryProvenance
    sourceCwd: string
    sourceProjectId?: string
    resident: boolean
    stale: boolean
  })[]
  candidates: MemoryCandidate[]
  archived: MemoryArchivedItem[]
  /** What a chat outside any project starts with; project items are added only inside their project. */
  profile: string
  origin?: MemoryOrigin
  sourceMissing?: boolean
  pending: number
  readOnly: boolean
  statements?: string[]
  evidenceQuotes?: MemoryEvidenceQuote[]
  organize?: MemoryOrganizeStatus
}

export type ProjectMemoryAction =
  | { action: 'configure'; enabled: boolean }
  | { action: 'add'; text: string; category: MemoryCategory; scope?: MemoryScope; projectCwd?: string; projectId?: string; pinned?: boolean }
  | { action: 'forget'; id: string; version: number }
  | { action: 'undo'; id: string; version?: number }
  | { action: 'restore'; archivedId: string }
  | { action: 'inspect'; id: string; version: number }
  | {
      action: 'edit'
      id: string
      version: number
      title?: string
      text: string
      anchors?: string[]
      pinned: boolean
      scope?: MemoryScope
      category?: MemoryCategory
      projectCwd?: string
      projectId?: string
    }
  | { action: 'candidate.accept'; id: string; text?: string; category?: MemoryCategory; scope?: MemoryScope }
  | { action: 'candidate.dismiss'; id: string }
  | { action: 'organize.now'; model?: string }
  | {
      action: 'promote'
      title: string
      text: string
      kind?: 'note' | 'preference' | 'correction'
      scope?: MemoryScope
      anchors?: string[]
      sourceSessionId?: string
      sourceFile?: string
      sourceCwd?: string
    }

/**
 * 将新旧字段统一归入三大分组，保证旧数据零丢失且回退旧版可读。
 * 旧条目没写 scope 时一律算项目内的，否则会带进所有项目。
 */
export function memoryCategoryOf(item: { kind: MemoryKind; scope?: MemoryScope; category?: MemoryCategory }): MemoryCategory {
  if ((item.scope ?? 'project') === 'project') return 'project'
  if (item.category === 'workflow' || item.category === 'profile' || item.category === 'project') return item.category
  if (item.kind === 'note') return 'profile'
  return 'workflow'
}

export function legacyKindForCategory(category: MemoryCategory, fallback: MemoryKind = 'preference'): 'preference' | 'correction' | 'note' {
  if (category === 'profile') return 'note'
  if (fallback === 'correction') return 'correction'
  return 'preference'
}

export function deriveMemoryTitle(text: string, fallback = ''): string {
  const clean = (fallback || text).replace(/\s+/g, ' ').trim()
  const chars = Array.from(clean)
  return chars.length > 48 ? `${chars.slice(0, 47).join('')}…` : clean
}
