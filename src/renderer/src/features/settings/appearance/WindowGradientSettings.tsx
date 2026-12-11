import { useState, type ReactElement } from 'react'
import { useI18n } from '../../../i18n'
import {
  WINDOW_GRADIENT_BRIGHTNESS_MAX,
  WINDOW_GRADIENT_BRIGHTNESS_MIN,
  WINDOW_GRADIENT_DEFAULT,
  WINDOW_GRADIENT_FLOOR_MAX,
  WINDOW_GRADIENT_FLOOR_MIN,
  WINDOW_GRADIENT_SPREAD_MAX,
  WINDOW_GRADIENT_SPREAD_MIN,
  WINDOW_GRADIENT_TRAIL_LIFE_MAX,
  WINDOW_GRADIENT_TRAIL_LIFE_MIN,
  WINDOW_GRADIENT_TRAIL_SIZE_MAX,
  WINDOW_GRADIENT_TRAIL_SIZE_MIN,
  WINDOW_GRADIENT_TRAIL_STRENGTH_MAX,
  WINDOW_GRADIENT_TRAIL_STRENGTH_MIN,
  resolveWindowGradient,
  type WindowGradient
} from '../../../../../shared/appearance'
import { useStore } from '../../../state/store'
import { ColorWell, GradientChip } from '../../../ui'
import { GRADIENT_PRESETS, matchPreset, setGradientPreview } from '../../ambient/window-gradient'
import { SettingsSelect, SettingsSlider, SettingsSubLine, SettingsSwitch } from '../coss/kit'

interface GradientText {
  preset: string
  presetDesc: string
  presetCustom: string
  colors: string
  from: string
  to: string
  spread: string
  brightness: string
  floor: string
  floorDesc: string
  trail: string
  trailDesc: string
  trailSize: string
  trailStrength: string
  trailLife: string
  reset: (name: string) => string
}

const TEXT: Record<'zh-CN' | 'en-US', GradientText> = {
  'zh-CN': {
    preset: '配色方案',
    presetDesc: '套用后还能再调。',
    presetCustom: '自定义',
    colors: '调色',
    from: '主色一',
    to: '主色二',
    spread: '柔化',
    brightness: '亮度',
    floor: '最暗下限',
    floorDesc: '0 为不限。',
    trail: '鼠标拖尾',
    trailDesc: '减少动态效果时停用。',
    trailSize: '拖尾大小',
    trailStrength: '拖尾强度',
    trailLife: '拖尾时长',
    reset: (name) => `恢复默认${name}`
  },
  'en-US': {
    preset: 'Palette',
    presetDesc: 'Fine-tune after applying.',
    presetCustom: 'Custom',
    colors: 'Colors',
    from: 'First color',
    to: 'Second color',
    spread: 'Softness',
    brightness: 'Brightness',
    floor: 'Darkest floor',
    floorDesc: '0 means no floor.',
    trail: 'Pointer trail',
    trailDesc: 'Off with reduced motion.',
    trailSize: 'Trail size',
    trailStrength: 'Trail strength',
    trailLife: 'Trail duration',
    reset: (name) => `Reset ${name.toLowerCase()}`
  }
}

type NumberField = 'spread' | 'brightness' | 'floor' | 'trailSize' | 'trailStrength' | 'trailLife'

interface RangeSpec {
  field: NumberField
  label: string
  description?: string
  min: number
  max: number
  format: (value: number) => string
}

const percent = (value: number): string => `${Math.round(value * 100)}%`

function reportSaveFailure(error: unknown): void {
  useStore.getState().notify('error', error instanceof Error ? error.message : String(error))
}

export function WindowGradientSettings(): ReactElement {
  const { lang } = useI18n()
  const en = lang === 'en-US'
  const text = TEXT[en ? 'en-US' : 'zh-CN']
  const saved = useStore((s) => s.settings?.windowGradient)
  const patchSettings = useStore((s) => s.patchSettings)
  const current = resolveWindowGradient(saved)
  const [draft, setDraft] = useState<Partial<WindowGradient> | null>(null)
  const shown = draft ? { ...current, ...draft } : current
  const preset = matchPreset(shown)

  const preview = (next: Partial<WindowGradient>): void => {
    const merged = { ...draft, ...next }
    setDraft(merged)
    setGradientPreview(merged)
  }
  const save = (next: Partial<WindowGradient>): void => {
    setDraft(null)
    setGradientPreview(null)
    void patchSettings({ windowGradient: { ...current, ...draft, ...next } }).catch(reportSaveFailure)
  }

  const range = ({ field, label, description, min, max, format }: RangeSpec): ReactElement => (
    <SettingsSubLine
      key={field}
      settingId={`appearance-window-gradient-${field}`}
      label={label}
      description={description}
      fill
      control={
        <SettingsSlider
          label={label}
          min={min}
          max={max}
          step={0.05}
          value={shown[field]}
          format={format}
          peek
          onChange={(value) => preview({ [field]: value })}
          onChangeEnd={(value) => save({ [field]: value })}
          reset={{
            label: text.reset(label),
            hidden: shown[field] === WINDOW_GRADIENT_DEFAULT[field],
            onPress: () => save({ [field]: WINDOW_GRADIENT_DEFAULT[field] }),
            testId: `v3-reset-window-gradient-${field}`
          }}
          testId={`v3-window-gradient-${field}`}
        />
      }
    />
  )

  const presetOptions = [
    ...GRADIENT_PRESETS.map((p) => ({
      value: p.id,
      label: en ? p.en : p.zh,
      icon: <GradientChip colors={[p.value.from, p.value.to]} />,
      testId: `v3-window-gradient-preset-${p.id}`
    })),
    ...(preset ? [] : [{ value: 'custom', label: text.presetCustom }])
  ]

  return (
    <>
      <SettingsSubLine
        settingId="appearance-window-gradient-preset"
        label={text.preset}
        description={text.presetDesc}
        fill
        control={
          <SettingsSelect
            label={text.preset}
            value={preset ?? 'custom'}
            options={presetOptions}
            testId="v3-window-gradient-preset"
            onChange={(id) => {
              const hit = GRADIENT_PRESETS.find((p) => p.id === id)
              if (hit) save(hit.value)
            }}
          />
        }
      />
      <SettingsSubLine
        settingId="appearance-window-gradient-colors"
        label={text.colors}
        control={
          <>
            <ColorWell label={text.from} value={shown.from} onChange={(from) => preview({ from })} onChangeEnd={(from) => save({ from })} testId="v3-window-gradient-from" />
            <ColorWell label={text.to} value={shown.to} onChange={(to) => preview({ to })} onChangeEnd={(to) => save({ to })} testId="v3-window-gradient-to" />
          </>
        }
      />
      {range({ field: 'spread', label: text.spread, min: WINDOW_GRADIENT_SPREAD_MIN, max: WINDOW_GRADIENT_SPREAD_MAX, format: percent })}
      {range({ field: 'brightness', label: text.brightness, min: WINDOW_GRADIENT_BRIGHTNESS_MIN, max: WINDOW_GRADIENT_BRIGHTNESS_MAX, format: percent })}
      {range({ field: 'floor', label: text.floor, description: text.floorDesc, min: WINDOW_GRADIENT_FLOOR_MIN, max: WINDOW_GRADIENT_FLOOR_MAX, format: percent })}
      <SettingsSubLine
        settingId="appearance-window-gradient-trail"
        label={text.trail}
        description={text.trailDesc}
        control={<SettingsSwitch label={text.trail} checked={shown.trail} onChange={(trail) => save({ trail })} testId="v3-window-gradient-trail" />}
      />
      {shown.trail ? (
        <>
          {range({ field: 'trailSize', label: text.trailSize, min: WINDOW_GRADIENT_TRAIL_SIZE_MIN, max: WINDOW_GRADIENT_TRAIL_SIZE_MAX, format: percent })}
          {range({ field: 'trailStrength', label: text.trailStrength, min: WINDOW_GRADIENT_TRAIL_STRENGTH_MIN, max: WINDOW_GRADIENT_TRAIL_STRENGTH_MAX, format: percent })}
          {range({ field: 'trailLife', label: text.trailLife, min: WINDOW_GRADIENT_TRAIL_LIFE_MIN, max: WINDOW_GRADIENT_TRAIL_LIFE_MAX, format: (value) => (en ? `${value.toFixed(2)}s` : `${value.toFixed(2)} 秒`) })}
        </>
      ) : null}
    </>
  )
}
