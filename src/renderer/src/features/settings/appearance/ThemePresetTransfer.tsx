import { useRef, useState, type ReactElement } from 'react'
import type { AppSettings } from '../../../../../shared/ipc'
import { useI18n } from '../../../i18n'
import { useStore } from '../../../state/store'
import { Download, Upload } from '../../../ui/icons'
import { Button, SettingsCard, SettingsInlineAlert, SettingsLine } from '../coss/kit'

const APPEARANCE_PRESET_KEYS = [
  'theme',
  'fontUi',
  'fontUiCustom',
  'fontCode',
  'fontCodeCustom',
  'fontSizeUi',
  'density',
  'streamWidth',
  'reduceMotion',
  'scrollbars',
  'smoothText',
  'streamPlanCard',
  'renderMath',
  'shortcutOverrides'
] as const satisfies ReadonlyArray<keyof AppSettings>

type AppearancePresetKey = (typeof APPEARANCE_PRESET_KEYS)[number]

export function extractAppearancePreset(settings: AppSettings | null): Record<string, unknown> {
  const payload: Record<string, unknown> = {}
  if (!settings) return payload
  for (const key of APPEARANCE_PRESET_KEYS) {
    if (settings[key] !== undefined) payload[key] = settings[key]
  }
  return {
    format: 'inkstone-appearance-preset',
    version: 1,
    exportedAt: new Date().toISOString(),
    settings: payload
  }
}

export function parseAppearancePreset(rawText: string, en: boolean): { ok: true; patch: Partial<AppSettings> } | { ok: false; error: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return { ok: false, error: en ? 'Invalid JSON; the preset cannot be imported.' : 'JSON 格式有误，无法导入外观预设。' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: en ? 'The preset file must be a JSON object.' : '外观预设文件必须是 JSON 对象。' }
  }
  const obj = parsed as Record<string, unknown>
  const src = obj.settings && typeof obj.settings === 'object' && !Array.isArray(obj.settings)
    ? (obj.settings as Record<string, unknown>)
    : obj
  const patch: Partial<Record<AppearancePresetKey, unknown>> = {}
  for (const key of APPEARANCE_PRESET_KEYS) {
    if (src[key] !== undefined) patch[key] = src[key]
  }
  if (Object.keys(patch).length === 0) {
    return { ok: false, error: en ? 'No recognizable appearance or shortcut fields in this file.' : '文件中未找到可识别的外观/快捷键字段。' }
  }
  return { ok: true, patch: patch as Partial<AppSettings> }
}

export function ThemePresetTransfer(): ReactElement {
  const { lang } = useI18n()
  const en = lang === 'en-US'
  const settings = useStore((s) => s.settings)
  const patchSettings = useStore((s) => s.patchSettings)
  const notify = useStore((s) => s.notify)
  const fileRef = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')

  const handleExport = (): void => {
    setError('')
    const data = extractAppearancePreset(settings)
    const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `inkstone-theme-preset-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
    notify('info', en ? 'Appearance preset exported.' : '已导出外观与快捷键预设 JSON。')
  }

  const handleImport = async (file: File): Promise<void> => {
    setError('')
    if (file.size > 256 * 1024) {
      setError(en ? 'Preset file too large (max 256 KB).' : '预设文件超过 256 KB 上限。')
      return
    }
    try {
      const text = await file.text()
      const res = parseAppearancePreset(text, en)
      if (!res.ok) {
        setError(res.error)
        return
      }
      await patchSettings(res.patch)
      notify('info', en ? 'Appearance preset imported and applied.' : '外观与快捷键预设已导入并生效。')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  return (
    <SettingsCard
      title={en ? 'Theme & Keybinding Presets' : '外观主题与快捷键预设（导入 / 导出）'}
      description={en
        ? 'Export your theme, fonts, density, layout, and custom shortcuts as a portable JSON file.'
        : '将当前配色、字体、密度、排版与自定义快捷键打包为轻量 JSON 文件，便于备份或换机复用。'}
      settingId="appearance-preset-transfer"
    >
      <SettingsLine
        label={en ? 'Transfer Preset' : '预设备份与迁移'}
        description={error ? <SettingsInlineAlert>{error}</SettingsInlineAlert> : undefined}
        control={
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              hidden
              accept="application/json,.json"
              data-testid="appearance-preset-file"
              onChange={(e) => {
                const file = e.currentTarget.files?.[0]
                e.currentTarget.value = ''
                if (file) void handleImport(file)
              }}
            />
            <Button variant="outline" size="sm" onClick={handleExport} data-testid="appearance-preset-export">
              <Download className="size-3.5" /> {en ? 'Export JSON' : '导出 JSON'}
            </Button>
            <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()} data-testid="appearance-preset-import">
              <Upload className="size-3.5" /> {en ? 'Import JSON' : '导入 JSON'}
            </Button>
          </div>
        }
      />
    </SettingsCard>
  )
}
