import type { AppUpdateStatus } from '../../../../../shared/app-update'
import type { SoundSettings } from '../../../../../shared/ipc'
import type { PermissionMode } from '../../../../../shared/approval'

export type GeneralSectionId = 'session' | 'notifications' | 'security' | 'devices' | 'data' | 'about'

export const GENERAL_LEGACY_MAP: Readonly<Record<string, GeneralSectionId>> = {
  workspace: 'session',
  devices: 'devices',
  remote: 'devices',
  peer: 'devices',
  about: 'about',
  status: 'about'
}

export const DEFAULT_SOUND_SETTINGS: SoundSettings = {
  enabled: false,
  volume: 0.4,
  notifications: true,
  events: { done: true, question: true, error: true },
  popups: { done: true, question: true, error: true }
}

export function bytesText(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '0 MB'
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  return `${Math.round(bytes / 1024 ** 2)} MB`
}

export function formatWhen(at: number | null | undefined, never: string, lang: string): string {
  if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) return never
  try {
    return new Date(at).toLocaleString(lang === 'en-US' ? 'en-US' : 'zh-CN')
  } catch {
    return never
  }
}

export function mergeSound(base: SoundSettings, patch: Partial<SoundSettings>): SoundSettings {
  return {
    ...base,
    ...patch,
    events: { ...base.events, ...(patch.events ?? {}) },
    popups: { ...base.popups, ...(patch.popups ?? {}) }
  }
}

export function permissionNeedsConfirm(next: PermissionMode): boolean {
  return next === 'all'
}

export function piSourceLabel(source: string | undefined): string {
  switch (source) {
    case 'bundled':
      return 'bundled'
    case 'global':
      return 'global'
    case 'override':
      return 'override'
    case 'env':
      return 'env'
    case 'path':
      return 'path'
    case 'shell':
      return 'shell'
    default:
      return '—'
  }
}

export function updatePercent(status: AppUpdateStatus | null): number | null {
  if (status?.phase !== 'downloading') return null
  const value = Number(status.percent)
  return Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value))) : 0
}

export function updateStatusDetail(status: AppUpdateStatus | null): string {
  if (!status) return ''
  const parts: string[] = []
  if (status.latest && ['available', 'downloading', 'downloaded', 'manual'].includes(status.phase)) parts.push(status.latest)
  const percent = updatePercent(status)
  if (percent !== null) parts.push(`${percent}%`)
  if (status.error && (status.phase === 'error' || status.phase === 'downloaded')) parts.push(status.error)
  return parts.join(' · ')
}

export function joinDescription(parts: ReadonlyArray<string | false | null | undefined>): string {
  const list = parts.filter((part): part is string => typeof part === 'string' && part.trim() !== '')
  return list.map((part, index) => (index < list.length - 1 ? part.replace(/[。.]\s*$/, '') : part)).join(' · ')
}
