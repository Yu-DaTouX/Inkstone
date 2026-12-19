export interface MemoryItem {
  id: string
  version: number
  kind: 'note' | 'checkpoint' | 'episode'
  title: string
  text: string
  anchors: string[]
  updatedAt: number
  sessionId: string
  entryId: string | null
  pinned: boolean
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
  model: string
  items: (MemoryItem & { sourceCwd: string; sourceProjectId?: string })[]
  origin?: MemoryOrigin
  pending: number
  failed: number
  callsToday: number
  readOnly: boolean
  statements?: string[]
}

export type ProjectMemoryAction =
  | { action: 'configure'; enabled: boolean; model: string }
  | { action: 'forget'; id: string; version: number }
  | { action: 'inspect'; id: string; version: number }
  | { action: 'edit'; id: string; version: number; title?: string; text: string; anchors?: string[]; pinned: boolean }
