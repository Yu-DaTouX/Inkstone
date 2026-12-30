import { normalizePermissionMode, PERMISSION_MODES, permissionModeLoosens } from './approval'
import { normalizeSuggestionInk, suggestionInks } from './suggestion-ink'

// 只投影标量偏好；项目目录、账号、远程接入与凭据不能随整份桌面设置传输。
export const preferenceOptions = {
  permissionMode: PERMISSION_MODES,
  responseDetail: ['brief', 'standard', 'detailed'],
  thinkingDisplay: ['summarized', 'updates'],
  suggestionInk: suggestionInks
} as const
export const preferenceDefaults = {
  guardOutsideWrites: false,
  checkpointsEnabled: true,
  nativeWebSearch: false,
  visualAnswers: true,
  streamLoopAutoContinue: true,
  quotaAutoResume: false,
  keepAwake: false,
  keepAwakeWhileWorking: true,
  keepAwakeOnBattery: true,
  promptSuggestions: true
} as const

export type RemotePreferences = {
  [K in keyof typeof preferenceOptions]: typeof preferenceOptions[K][number]
} & Record<keyof typeof preferenceDefaults, boolean>

export interface PreferenceChange {
  key: keyof RemotePreferences
  value: RemotePreferences[keyof RemotePreferences]
  expected: RemotePreferences[keyof RemotePreferences]
  confirmed?: true
}

export function needsPreferenceConfirmation(key: keyof RemotePreferences, value: PreferenceChange['value'], current: PreferenceChange['value']): boolean {
  return (key === 'permissionMode' && permissionModeLoosens(current, value)) || (key === 'guardOutsideWrites' && value === false)
}

export function isPreferenceChange(change: unknown): change is PreferenceChange {
  if (!change || typeof change !== 'object' || Array.isArray(change)) return false
  const { key, value, expected, confirmed } = change as PreferenceChange
  if (typeof key !== 'string' || Object.keys(change).some(k => !['key', 'value', 'expected', 'confirmed'].includes(k))) return false
  const valid = (v: unknown): boolean => Object.hasOwn(preferenceDefaults, key) ? typeof v === 'boolean'
    : Object.hasOwn(preferenceOptions, key) && preferenceOptions[key as keyof typeof preferenceOptions].some(option => option === v)
  return valid(value) && valid(expected) && value !== expected && (confirmed === true || (confirmed === undefined && !needsPreferenceConfirmation(key, value, expected)))
}

export function projectPreferences(settings: Partial<RemotePreferences>): RemotePreferences {
  const result: RemotePreferences = {
    ...preferenceDefaults,
    permissionMode: normalizePermissionMode(settings.permissionMode),
    responseDetail: settings.responseDetail === 'brief' || settings.responseDetail === 'detailed' ? settings.responseDetail : 'standard',
    thinkingDisplay: settings.thinkingDisplay === 'updates' ? 'updates' : 'summarized',
    suggestionInk: normalizeSuggestionInk(settings.suggestionInk) ?? 'green'
  }
  for (const key of Object.keys(preferenceDefaults) as (keyof typeof preferenceDefaults)[]) {
    if (typeof settings[key] === 'boolean') result[key] = settings[key]
  }
  return result
}
