export const STARTUP_INSTALL_WINDOW_MS = 2 * 60 * 1000

export interface StartupInstallProbe {
  pending?: string
  downloaded?: string
  current: string
  automatic: boolean
  busy: boolean
  sinceLaunchMs: number
}

export function startupInstallDue(probe: StartupInstallProbe): boolean {
  return !!probe.pending && probe.pending === probe.downloaded && probe.pending !== probe.current && probe.automatic && !probe.busy && probe.sinceLaunchMs <= STARTUP_INSTALL_WINDOW_MS
}

export const MAX_INSTALL_RESTARTS = 2

export interface InstallRestartRecord {
  version: string
  from: string
  count: number
  notified?: boolean
}

// The installer may land in a different directory than the exe it relaunches (e.g. two copies installed),
// so a restart that comes back on the same version must not be retried forever.
export function installRestartRecord(record: unknown, pending: string | undefined, current: string): InstallRestartRecord | undefined {
  if (!record || typeof record !== 'object' || !pending) return undefined
  const box = record as Partial<InstallRestartRecord>
  if (box.version !== pending || box.from !== current || typeof box.count !== 'number' || !Number.isFinite(box.count) || box.count < 1) return undefined
  return { version: box.version, from: box.from, count: Math.floor(box.count), ...(box.notified ? { notified: true } : {}) }
}

export function installRestartsExhausted(record: InstallRestartRecord | undefined): boolean {
  return !!record && record.count >= MAX_INSTALL_RESTARTS
}

export interface AppUpdateWhatsNew {
  version: string
  notes: string
}

export type AppUpdateInstallStage = 'backup' | 'restart'

export interface AppUpdateStatus {
  phase: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'downloaded' | 'error' | 'manual'
  current: string
  latest?: string
  percent?: number
  error?: string
  installing?: AppUpdateInstallStage
  automatic: boolean
  packaged: boolean
  releaseUrl: string
}
