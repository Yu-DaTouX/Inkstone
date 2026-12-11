export const STARTUP_INSTALL_WINDOW_MS = 2 * 60 * 1000

export function compareAppVersions(a: string, b: string): number {
  const split = (raw: string): { core: number[]; pre: string[] } => {
    const cleaned = raw.trim().replace(/^[vV]/, '').split('+')[0] ?? ''
    const dash = cleaned.indexOf('-')
    const coreText = dash >= 0 ? cleaned.slice(0, dash) : cleaned
    const preText = dash >= 0 ? cleaned.slice(dash + 1) : ''
    const core = coreText.split('.').map((part) => {
      const n = Number.parseInt(part, 10)
      return Number.isFinite(n) && n >= 0 ? n : 0
    })
    const pre = preText ? preText.split('.').filter(Boolean) : []
    return { core, pre }
  }
  const left = split(a)
  const right = split(b)
  const maxCore = Math.max(left.core.length, right.core.length)
  for (let i = 0; i < maxCore; i++) {
    const lv = left.core[i] ?? 0
    const rv = right.core[i] ?? 0
    if (lv !== rv) return lv > rv ? 1 : -1
  }
  if (left.pre.length === 0 && right.pre.length === 0) return 0
  if (left.pre.length === 0) return 1
  if (right.pre.length === 0) return -1
  const maxPre = Math.max(left.pre.length, right.pre.length)
  for (let i = 0; i < maxPre; i++) {
    const lp = left.pre[i]
    const rp = right.pre[i]
    if (lp === undefined) return -1
    if (rp === undefined) return 1
    if (lp === rp) continue
    const lNum = /^\d+$/.test(lp)
    const rNum = /^\d+$/.test(rp)
    if (lNum && rNum) {
      const ln = Number(lp)
      const rn = Number(rp)
      if (ln !== rn) return ln > rn ? 1 : -1
      continue
    }
    if (lNum !== rNum) return lNum ? -1 : 1
    return lp > rp ? 1 : -1
  }
  return 0
}

export function normalizeInstallExe(exe?: string): string | undefined {
  if (typeof exe !== 'string') return undefined
  const trimmed = exe.trim()
  if (!trimmed) return undefined
  return trimmed.replace(/[\\/]+/g, '/').toLowerCase()
}

export interface StartupInstallProbe {
  pending?: string
  downloaded?: string
  current: string
  automatic: boolean
  // 用户在下载完成的提示里同意过这个版本
  approved: boolean
  busy: boolean
  sinceLaunchMs: number
}

export function startupInstallDue(probe: StartupInstallProbe): boolean {
  return !!probe.pending && probe.pending === probe.downloaded && probe.pending !== probe.current && probe.automatic && probe.approved && !probe.busy && probe.sinceLaunchMs <= STARTUP_INSTALL_WINDOW_MS
}

export const MAX_INSTALL_RESTARTS = 2

export interface InstallRestartRecord {
  version: string
  from: string
  count: number
  exe?: string
  notified?: boolean
}

// The installer may land in a different directory than the exe it relaunches (e.g. two copies installed),
// so a restart that comes back on the same version must not be retried forever.
export function installRestartRecord(record: unknown, pending: string | undefined, current: string, exe?: string): InstallRestartRecord | undefined {
  if (!record || typeof record !== 'object' || !pending) return undefined
  const box = record as Partial<InstallRestartRecord>
  if (box.version !== pending || box.from !== current || typeof box.count !== 'number' || !Number.isFinite(box.count) || box.count < 1) return undefined
  const recordExe = normalizeInstallExe(box.exe)
  const currentExe = normalizeInstallExe(exe)
  if (currentExe && recordExe && recordExe !== currentExe) return undefined
  return {
    version: box.version,
    from: box.from,
    count: Math.floor(box.count),
    ...(recordExe ? { exe: recordExe } : {}),
    ...(box.notified ? { notified: true } : {})
  }
}

export function installRestartsExhausted(record: InstallRestartRecord | undefined): boolean {
  return !!record && record.count >= MAX_INSTALL_RESTARTS
}

export interface AppUpdateWhatsNew {
  version: string
  notes: string
}

export type AppUpdateInstallStage = 'backup' | 'restart'
export type AppUpdateFailedStage = 'check' | 'download' | 'install'

export interface AppUpdateStatus {
  phase: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'downloaded' | 'error' | 'manual'
  current: string
  latest?: string
  percent?: number
  error?: string
  failedStage?: AppUpdateFailedStage
  installing?: AppUpdateInstallStage
  automatic: boolean
  packaged: boolean
  portable?: boolean
  releaseUrl: string
}
