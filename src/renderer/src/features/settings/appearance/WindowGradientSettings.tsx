import { useState, type ReactElement } from 'react'
import { useI18n } from '../../../i18n'
import { WINDOW_GRADIENT_BRIGHTNESS_MAX, WINDOW_GRADIENT_BRIGHTNESS_MIN, WINDOW_GRADIENT_SPREAD_MAX, WINDOW_GRADIENT_SPREAD_MIN, resolveWindowGradient, type WindowGradient } from '../../../../../shared/appearance'
import { useStore } from '../../../state/store'
import { ColorWell, GradientChip, Switch, Toggle, ToggleGroup } from '../../../ui'
import { GRADIENT_PRESETS, matchPreset, setGradientPreview } from '../../ambient/window-gradient'
import { SettingsRange, SettingsRow } from '../root/controls'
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
  trail: string
  trailDesc: string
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
    trail: '鼠标拖尾',
    trailDesc: '鼠标划过时颜色轻轻晕开；开启「减少动态效果」后停用。'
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
    trail: 'Pointer trail',
    trailDesc: 'Colors smear softly as the pointer passes; off when reduce motion is on.'
  }
}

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
      <SettingsRow nested settingId="appearance-window-gradient-spread" label={text.spread} description={text.spreadDesc}>
        <SettingsRange
          label={text.spread}
          min={WINDOW_GRADIENT_SPREAD_MIN}
          max={WINDOW_GRADIENT_SPREAD_MAX}
          step={0.05}
          value={shown.spread}
          format={(value) => `${Math.round(value * 100)}%`}
          unit="fraction"
          onChange={(spread) => preview({ spread })}
          onChangeEnd={(spread) => save({ spread })}
          testId="v3-window-gradient-spread"
        />
      </SettingsRow>
      <SettingsRow nested settingId="appearance-window-gradient-brightness" label={text.brightness} description={text.brightnessDesc}>
        <SettingsRange
          label={text.brightness}
          min={WINDOW_GRADIENT_BRIGHTNESS_MIN}
          max={WINDOW_GRADIENT_BRIGHTNESS_MAX}
          step={0.05}
          value={shown.brightness}
          format={(value) => `${Math.round(value * 100)}%`}
          unit="fraction"
          onChange={(brightness) => preview({ brightness })}
          onChangeEnd={(brightness) => save({ brightness })}
          testId="v3-window-gradient-brightness"
        />
      </SettingsRow>
      <SettingsRow nested settingId="appearance-window-gradient-trail" label={text.trail} description={text.trailDesc}>
        <Switch aria-label={text.trail} isSelected={shown.trail} onChange={(trail) => save({ trail })} data-testid="v3-window-gradient-trail" />
      </SettingsRow>
    </>
  )
}
