export interface CheckpointRecord {
  id: string
  sessionKey: string
  at: number
  textHash: string
  preview: string
  kind: 'turn' | 'restore'
}

export interface CheckpointChange {
  path: string
  status: 'M' | 'A' | 'D'
  /** 只撤一轮时：不是写文件工具改的，是命令这类改的 */
  command?: true
}

/** 回退时留着没动的文件，和留着的原因 */
export interface CheckpointKept {
  path: string
  reason: 'changed' | 'later' | 'other' | 'unclear' | 'unsaved' | 'link' | 'failed'
}

/** 从「本轮改动」卡片撤销：只撤这一轮 */
export interface TurnUndoScope {
  /** 卡片上列的改动 */
  files: string[]
  /** 卡片上列的、回复里提到的文件，不一定是这一轮改的 */
  mentioned?: string[]
  /** 下一句话发出的时刻，之后的改动算后面几轮 */
  until?: number
}

export interface CheckpointPreview {
  ok: boolean
  error?: string
  changes: CheckpointChange[]
  total: number
  /** 项目文件夹整个不见了，恢复时会按原路径重建 */
  folderMissing?: boolean
  /** 存档时有项目自己的 .git，现在被删了：存档不含它，提交记录找不回 */
  gitDirLost?: boolean
  /** 存档时超过单文件上限没存、现在又不见的文件 */
  unsavedLost?: string[]
  kept?: CheckpointKept[]
}

/** 正在看的会话。切过去只换了画面，主进程激活的可能还是上一个 */
export interface CheckpointView {
  sessionId: string
  sessionFile?: string
}

export interface CheckpointRestoreResult {
  ok: boolean
  error?: string
  undoId?: string
  mayHaveChanged?: boolean
  restored: number
  kept?: CheckpointKept[]
}

export interface SessionChangeFile {
  path: string
  /** 绑定项目、会话、首个检查点和此文件两侧的内容与类型。 */
  version: string
  status: CheckpointChange['status']
  added: number | null
  removed: number | null
  binary: boolean
}

export interface SessionChanges {
  ok: boolean
  error?: string
  since: number | null
  files: SessionChangeFile[]
  total: number
}

export interface SessionFileDiff {
  ok: boolean
  error?: string
  patch: string
  truncated: boolean
  binary: boolean
}

export interface SessionFileRevert {
  ok: boolean
  error?: string
}

export interface WorkspaceFit {
  files: number
  tooManyFiles: boolean
  oversizedFiles: number
  largest: { path: string; bytes: number } | null
  totalBytes: number
  tooLarge: boolean
  fits: boolean
}

export function textFingerprint(text: string): string {
  let h = 2166136261
  const s = text.replace(/\s+/g, ' ').trim()
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return `${(h >>> 0).toString(16)}:${s.length}`
}

export function matchCheckpoint(records: readonly CheckpointRecord[], text: string, timestamp: number | undefined): CheckpointRecord | null {
  const hash = textFingerprint(text)
  let best: CheckpointRecord | null = null
  let bestGap = Number.POSITIVE_INFINITY
  for (const record of records) {
    if (record.kind !== 'turn' || record.textHash !== hash) continue
    const gap = timestamp ? Math.abs(record.at - timestamp) : 0
    if (timestamp && gap > 10 * 60 * 1000) continue
    if (gap === bestGap) best = null
    if (gap < bestGap) {
      best = record
      bestGap = gap
    }
  }
  return best
}
