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
import { ColorWell, GradientChip, Switch, Toggle, ToggleGroup } from '../../../ui'
import { GRADIENT_PRESETS, matchPreset, setGradientPreview } from '../../ambient/window-gradient'
import { SettingsRange, SettingsRow, type RangeUnit } from '../root/controls'
import './window-gradient-settings.css'

interface GradientText {
  preset: string
  presetDesc: string
  colors: string
  colorsDesc: string
  from: string
  to: string
  spread: string
  spreadDesc: string
  brightness: string
  brightnessDesc: string
  floor: string
  floorDesc: string
  trail: string
  trailDesc: string
  trailSize: string
  trailSizeDesc: string
  trailStrength: string
  trailStrengthDesc: string
  trailLife: string
  trailLifeDesc: string
  reset: (name: string) => string
}

const TEXT: Record<'zh-CN' | 'en-US', GradientText> = {
  'zh-CN': {
    preset: '配色方案',
    presetDesc: '一键套用配色与柔化程度，之后还能再调。',
    colors: '调色',
    colorsDesc: '两种主色交错铺开，重叠处自然过渡。',
    from: '主色一',
    to: '主色二',
    spread: '柔化',
    spreadDesc: '色块越大，过渡越柔和。',
    brightness: '亮度',
    brightnessDesc: '整体提亮渐变，不影响文字颜色。',
    floor: '最暗下限',
    floorDesc: '色块之间最暗处不低于两色中间色的这个比例，0 为不限。',
    trail: '鼠标拖尾',
    trailDesc: '鼠标划过时颜色轻轻晕开；开启「减少动态效果」后停用。',
    trailSize: '拖尾大小',
    trailSizeDesc: '每段墨迹的晕开范围。',
    trailStrength: '拖尾强度',
    trailStrengthDesc: '颜色被拖动的程度，越大越明显。',
    trailLife: '拖尾时长',
    trailLifeDesc: '鼠标停下后墨迹多久散尽。',
    reset: (name) => `恢复默认${name}`
  },
  'en-US': {
    preset: 'Palette',
    presetDesc: 'Apply colors and softness in one click, then fine-tune.',
    colors: 'Colors',
    colorsDesc: 'Two colors overlap and blend where they meet.',
    from: 'First color',
    to: 'Second color',
    spread: 'Softness',
    spreadDesc: 'Larger blobs blend more gently.',
    brightness: 'Brightness',
    brightnessDesc: 'Lightens the gradient; text colors stay the same.',
    floor: 'Darkest floor',
    floorDesc: 'Gaps between blobs stay at least this share of the mid color; 0 means no floor.',
    trail: 'Pointer trail',
    trailDesc: 'Colors smear softly as the pointer passes; off when reduce motion is on.',
    trailSize: 'Trail size',
    trailSizeDesc: 'How far each smear spreads.',
    trailStrength: 'Trail strength',
    trailStrengthDesc: 'How strongly colors are pulled; higher is more visible.',
    trailLife: 'Trail duration',
    trailLifeDesc: 'How long the smear lingers after the pointer stops.',
    reset: (name) => `Reset ${name.toLowerCase()}`
  }
}

type NumberField = 'spread' | 'brightness' | 'floor' | 'trailSize' | 'trailStrength' | 'trailLife'

interface RangeSpec {
  field: NumberField
  label: string
  description: string
  min: number
  max: number
  format: (value: number) => string
  unit?: RangeUnit
  formatOptions?: Intl.NumberFormatOptions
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

  const range = ({ field, label, description, min, max, format, unit, formatOptions }: RangeSpec): ReactElement => (
    <SettingsRow key={field} nested settingId={`appearance-window-gradient-${field}`} label={label} description={description}>
      <SettingsRange
        label={label}
        min={min}
        max={max}
        step={0.05}
        value={shown[field]}
        format={format}
        unit={unit}
        formatOptions={formatOptions}
        onChange={(value) => preview({ [field]: value })}
        onChangeEnd={(value) => save({ [field]: value })}
        reset={shown[field] !== WINDOW_GRADIENT_DEFAULT[field] ? { label: text.reset(label), onPress: () => save({ [field]: WINDOW_GRADIENT_DEFAULT[field] }), testId: `v3-reset-window-gradient-${field}` } : undefined}
        testId={`v3-window-gradient-${field}`}
      />
    </SettingsRow>
  )

  return (
    <>
      <SettingsRow nested block settingId="appearance-window-gradient-preset" label={text.preset} description={text.presetDesc}>
        <ToggleGroup
          aria-label={text.preset}
          variant="outline"
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={preset ? [preset] : []}
          onSelectionChange={(keys) => {
            const hit = GRADIENT_PRESETS.find((p) => keys.has(p.id))
            if (hit) save(hit.value)
          }}
          className="window-gradient-presets"
        >
          {GRADIENT_PRESETS.map((p) => (
            <Toggle key={p.id} id={p.id} data-testid={`v3-window-gradient-preset-${p.id}`}>
              <GradientChip colors={[p.value.from, p.value.to]} />
              {en ? p.en : p.zh}
            </Toggle>
          ))}
        </ToggleGroup>
      </SettingsRow>
      <SettingsRow nested settingId="appearance-window-gradient-colors" label={text.colors} description={text.colorsDesc}>
        <div className="window-gradient-colors">
          <ColorWell label={text.from} value={shown.from} onChange={(from) => preview({ from })} onChangeEnd={(from) => save({ from })} testId="v3-window-gradient-from" />
          <ColorWell label={text.to} value={shown.to} onChange={(to) => preview({ to })} onChangeEnd={(to) => save({ to })} testId="v3-window-gradient-to" />
        </div>
      </SettingsRow>
      {range({ field: 'spread', label: text.spread, description: text.spreadDesc, min: WINDOW_GRADIENT_SPREAD_MIN, max: WINDOW_GRADIENT_SPREAD_MAX, format: percent, unit: 'fraction' })}
      {range({ field: 'brightness', label: text.brightness, description: text.brightnessDesc, min: WINDOW_GRADIENT_BRIGHTNESS_MIN, max: WINDOW_GRADIENT_BRIGHTNESS_MAX, format: percent, unit: 'fraction' })}
      {range({ field: 'floor', label: text.floor, description: text.floorDesc, min: WINDOW_GRADIENT_FLOOR_MIN, max: WINDOW_GRADIENT_FLOOR_MAX, format: percent, unit: 'fraction' })}
      <SettingsRow nested settingId="appearance-window-gradient-trail" label={text.trail} description={text.trailDesc}>
        <Switch aria-label={text.trail} isSelected={shown.trail} onChange={(trail) => save({ trail })} data-testid="v3-window-gradient-trail" />
      </SettingsRow>
      {shown.trail ? (
        <>
          {range({ field: 'trailSize', label: text.trailSize, description: text.trailSizeDesc, min: WINDOW_GRADIENT_TRAIL_SIZE_MIN, max: WINDOW_GRADIENT_TRAIL_SIZE_MAX, format: percent, unit: 'fraction' })}
          {range({ field: 'trailStrength', label: text.trailStrength, description: text.trailStrengthDesc, min: WINDOW_GRADIENT_TRAIL_STRENGTH_MIN, max: WINDOW_GRADIENT_TRAIL_STRENGTH_MAX, format: percent, unit: 'fraction' })}
          {range({ field: 'trailLife', label: text.trailLife, description: text.trailLifeDesc, min: WINDOW_GRADIENT_TRAIL_LIFE_MIN, max: WINDOW_GRADIENT_TRAIL_LIFE_MAX, format: (value) => (en ? `${value.toFixed(2)}s` : `${value.toFixed(2)} 秒`), formatOptions: { style: 'unit', unit: 'second', maximumFractionDigits: 2 } })}
        </>
      ) : null}
    </>
  )
}
