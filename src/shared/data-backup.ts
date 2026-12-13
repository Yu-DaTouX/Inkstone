export type BackupAction = 'create' | 'verify' | 'restore' | 'open-restored' | 'apply'

export interface BackupActionOptions {
  passphrase?: string
  sourcePath?: string
  skipCredentials?: boolean
}

export type BackupPartId = 'sessions' | 'attachments' | 'artifacts' | 'session-quotes' | 'checkpoints' | 'subagents'

export const BACKUP_PART_LABELS: Record<BackupPartId, { zh: string; en: string }> = {
  sessions: { zh: '会话记录', en: 'Session records' },
  attachments: { zh: '附件', en: 'Attachments' },
  artifacts: { zh: '成果文件', en: 'Artifacts' },
  'session-quotes': { zh: '引用片段', en: 'Quoted snippets' },
  checkpoints: { zh: '回退检查点', en: 'Checkpoints' },
  subagents: { zh: '子智能体记录', en: 'Subagent records' }
}

export interface BackupPartUsage {
  part: BackupPartId
  files: number
  bytes: number
}

export interface BackupChange {
  path: string
  kind: 'modified' | 'removed' | 'added'
}

export interface BackupTooLarge {
  parts: BackupPartUsage[]
  suggested: BackupPartId[]
  maxFiles: number
  maxBytes: number
}

export interface DamagedSessionRecords {
  path: string
  lines: number[]
  total: number
}

export interface BackupSummary {
  path: string
  createdAt: string
  files: number
  bytes: number
  hasCredentials?: boolean
  applied?: boolean
  damagedRecords?: DamagedSessionRecords[]
  skipped?: BackupPartUsage[]
  changed?: BackupChange[]
  changedTotal?: number
}

export interface AutoBackupEntry {
  path: string
  createdAt: string
  files: number
  bytes: number
  partial?: boolean
  hasCredentials?: boolean
  core?: boolean
}

export interface BackupProgress {
  action: BackupAction
  phase: 'scan' | 'verify' | 'copy' | 'rebase' | 'credentials'
  done: number
  total: number
  bytesDone?: number
  bytesTotal?: number
}

export type BackupResult = { ok: true; summary: BackupSummary } | { ok: false; cancelled?: boolean; error?: string; path?: string }
