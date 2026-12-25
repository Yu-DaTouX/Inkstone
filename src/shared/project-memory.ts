export type MemoryKind = 'note' | 'preference' | 'correction' | 'checkpoint' | 'episode'
export type MemoryScope = 'global' | 'project'

export interface MemoryItem {
  id: string
  version: number
  kind: MemoryKind
  title: string
  text: string
  anchors: string[]
  updatedAt: number
  sessionId: string
  entryId: string | null
  pinned: boolean
  scope: MemoryScope
  model?: string
}

export interface MemoryOrigin {
  file: string
  entryId?: string
  excerpt?: string
  sessionTitle?: string
}

export interface ProjectMemoryView {
  enabled: boolean
  items: (MemoryItem & { sourceCwd: string; sourceProjectId?: string; resident: boolean })[]
  /** What a chat outside any project starts with; project items are added only inside their project. */
  profile: string
  origin?: MemoryOrigin
  sourceMissing?: boolean
  pending: number
  readOnly: boolean
  statements?: string[]
}

export type ProjectMemoryAction =
  | { action: 'configure'; enabled: boolean }
  | { action: 'forget'; id: string; version: number }
  | { action: 'inspect'; id: string; version: number }
  | { action: 'edit'; id: string; version: number; title?: string; text: string; anchors?: string[]; pinned: boolean; scope?: MemoryScope }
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
