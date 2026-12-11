import { useEffect, useState, type ReactElement } from 'react'
import { useI18n } from '../../../i18n'
import type { AppSettings } from '../../../../../shared/ipc'
import {
  CONTRAST_DEFAULT,
  CONTRAST_MAX,
  CONTRAST_MIN,
  GLASS_OPACITY_DEFAULT,
  GLASS_OPACITY_MAX,
  GLASS_OPACITY_MIN,
  PANEL_MOTION_DEFAULT,
  PANEL_MOTION_MAX,
  PANEL_MOTION_MIN,
  SESSIONBAR_OPACITY_DEFAULT,
  SESSIONBAR_OPACITY_MAX,
  SESSIONBAR_OPACITY_MIN,
  WINDOW_GLASS_OPACITY_DEFAULT,
  WINDOW_GLASS_OPACITY_MAX,
  WINDOW_GLASS_OPACITY_MIN,
  WINDOW_GLASS_DEFAULT,
  type WindowGlass
} from '../../../../../shared/appearance'
import { useStore } from '../../../state/store'
import { fileViewSettingsStore } from '../../preview/use-file-view-settings'
import { SettingsCard, SettingsLine, SettingsSelect, SettingsSlider, SettingsSubLine, SettingsSwitch } from '../coss/kit'
import { WindowGradientSettings } from './WindowGradientSettings'
import { applyAppearanceV3 } from '../../../lib/appearance-v3'

interface TuningText {
  group: string
  window: string
  windowDesc: string
  windowSide: string
  windowFull: string
  windowGradient: string
  windowOff: string
  windowOpacity: string
  windowOpacityDesc: string
  glass: string
  glassDesc: string
  sessionBar: string
  sessionBarDesc: string
  contrast: string
  contrastDesc: string
  wrap: string
  wrapDesc: string
  whitespace: string
  whitespaceDesc: string
  panel: string
  panelDesc: string
  instant: string
  reset: (name: string) => string
}

const TEXT: Record<'zh-CN' | 'en-US', TuningText> = {
  'zh-CN': {
    group: '界面',
    window: '窗口玻璃',
    windowDesc: 'Windows 11 上透出模糊的桌面：只给左栏，或整个窗口；渐变用自选配色铺满窗口。',
    windowSide: '仅左栏',
    windowFull: '全窗口',
    windowGradient: '渐变',
    windowOff: '关闭',
    windowOpacity: '窗口不透明度',
    windowOpacityDesc: '越大越实，背后透出得越少。',
    glass: '毛玻璃不透明度',
    glassDesc: '越大越实，越少透出背后内容。',
    sessionBar: '会话栏底色不透明度',
    sessionBarDesc: '右侧会话栏背后那层底色的深浅，0 为全透明。',
    contrast: '对比度',
    contrastDesc: '整体调强或调弱次要文字和边框的颜色。',
    wrap: '代码自动换行',
    wrapDesc: '代码块、diff 和预览默认折行，每块可单独切换。',
    whitespace: 'diff 忽略空白变更',
    whitespaceDesc: '变更面板不显示只改了缩进或空格的行。',
    panel: '面板动画时长',
    panelDesc: '侧栏和会话栏开合速度，0 为立即。',
    instant: '立即',
    reset: (name) => `恢复默认${name}`
  },
  'en-US': {
    group: 'Interface',
    window: 'Window glass',
    windowDesc: 'On Windows 11, show the blurred desktop behind the sidebar or the whole window; Gradient fills the window with colors you pick.',
    windowSide: 'Sidebar',
    windowFull: 'Whole window',
    windowGradient: 'Gradient',
    windowOff: 'Off',
    windowOpacity: 'Window opacity',
    windowOpacityDesc: 'Higher is more solid; less shows through.',
    glass: 'Glass opacity',
    glassDesc: 'Higher is more solid, less see-through.',
    sessionBar: 'Session bar backing',
    sessionBarDesc: 'Opacity of the backing behind the session bar; 0 is clear.',
    contrast: 'Contrast',
    contrastDesc: 'Strength of secondary text and borders.',
    wrap: 'Word wrap',
    wrapDesc: 'Wrap long lines in code, diffs and previews; toggle per block.',
    whitespace: 'Hide whitespace changes',
    whitespaceDesc: 'The changes panel skips lines that only changed indentation or spaces.',
    panel: 'Panel animations',
    panelDesc: 'Sidebar and session bar speed; 0 is instant.',
    instant: 'Instant',
    reset: (name) => `Reset ${name.toLowerCase()}`
  }
}

type NumberKey = 'glassOpacity' | 'sessionBarOpacity' | 'windowGlassOpacity' | 'contrast' | 'panelMotionMs'

const SETTING_IDS: Record<NumberKey, string> = { glassOpacity: 'appearance-glass-opacity', sessionBarOpacity: 'appearance-sessionbar-opacity', windowGlassOpacity: 'appearance-window-glass-opacity', contrast: 'appearance-contrast', panelMotionMs: 'appearance-panel-motion' }

function reportSaveFailure(error: unknown): void {
  useStore.getState().notify('error', error instanceof Error ? error.message : String(error))
}

function SliderRow({ settingKey, label, description, min, max, step, fallback, format, resetLabel, nested }: {
  settingKey: NumberKey
  label: string
  description: string
  min: number
  max: number
  step: number
  fallback: number
  format: (value: number) => string
  resetLabel: string
  nested?: boolean
}): ReactElement {
  const saved = useStore((s) => s.settings?.[settingKey])
  const patchSettings = useStore((s) => s.patchSettings)
  const [draft, setDraft] = useState<number | null>(null)
  useEffect(() => setDraft(null), [saved])
  const value = draft ?? saved ?? fallback
  const apply = (next?: number): void => {
    const current = useStore.getState().settings
    if (current) applyAppearanceV3(document.documentElement, next === undefined ? current : { ...current, [settingKey]: next })
  }
  const preview = (next: number): void => {
    setDraft(next)
    apply(next)
  }
  const save = (next: number | undefined): void => {
    void patchSettings({ [settingKey]: next } as Partial<AppSettings>).catch((error: unknown) => {
      setDraft(null)
      apply()
      reportSaveFailure(error)
    })
  }
  const slider = (
    <SettingsSlider
      label={label}
      min={min}
      max={max}
      step={step}
      value={value}
      format={format}
      peek
      onChange={preview}
      onChangeEnd={save}
      reset={{ label: resetLabel, hidden: saved === undefined, onPress: () => save(undefined), testId: `v3-reset-${settingKey}` }}
      testId={`v3-slider-${settingKey}`}
    />
  )
  return nested
    ? <SettingsSubLine settingId={SETTING_IDS[settingKey]} label={label} description={description} fill control={slider} />
    : <SettingsLine settingId={SETTING_IDS[settingKey]} label={label} description={description} fill control={slider} />
}

export function InterfaceTuningSettings(): ReactElement {
  const { lang } = useI18n()
  const text = TEXT[lang === 'en-US' ? 'en-US' : 'zh-CN']
  const codeWrap = useStore((s) => s.settings?.codeWrap !== false)
  const ignoreWhitespace = useStore((s) => s.settings?.diffIgnoreWhitespace === true)
  const patchSettings = useStore((s) => s.patchSettings)
  const windowGlass: WindowGlass = useStore((s) => s.settings?.windowGlass ?? WINDOW_GLASS_DEFAULT)
  const light = useStore((s) => s.settings?.theme === 'light')
  const setWrap = (next: boolean): void => {
    fileViewSettingsStore().set('wordWrap', next)
    void patchSettings({ codeWrap: next ? undefined : false }).catch(reportSaveFailure)
  }
  return (
    <SettingsCard title={text.group}>
      <SettingsLine
        settingId="appearance-window-glass"
        label={text.window}
        description={text.windowDesc}
        fill
        control={
          <SettingsSelect
            label={text.window}
            value={windowGlass}
            testId="v3-window-glass"
            options={[
              { value: 'side', label: text.windowSide, testId: 'v3-window-glass-side' },
              { value: 'full', label: text.windowFull, testId: 'v3-window-glass-full' },
              { value: 'gradient', label: text.windowGradient, testId: 'v3-window-glass-gradient' },
              { value: 'off', label: text.windowOff, testId: 'v3-window-glass-off' }
            ]}
            onChange={(next) => void patchSettings({ windowGlass: next === WINDOW_GLASS_DEFAULT ? undefined : next }).catch(reportSaveFailure)}
          />
        }
        subOpen={windowGlass !== 'off'}
        sub={
          <>
            <SliderRow
              nested
              settingKey="windowGlassOpacity"
              label={text.windowOpacity}
              description={text.windowOpacityDesc}
              min={WINDOW_GLASS_OPACITY_MIN}
              max={WINDOW_GLASS_OPACITY_MAX}
              step={5}
              fallback={WINDOW_GLASS_OPACITY_DEFAULT}
              format={(value) => `${value}%`}
              resetLabel={text.reset(text.windowOpacity)}
            />
            {windowGlass === 'gradient' ? <WindowGradientSettings /> : null}
          </>
        }
      />
      <SliderRow
        settingKey="glassOpacity"
        label={text.glass}
        description={text.glassDesc}
        min={GLASS_OPACITY_MIN}
        max={GLASS_OPACITY_MAX}
        step={5}
        fallback={GLASS_OPACITY_DEFAULT}
        format={(value) => `${value}%`}
        resetLabel={text.reset(text.glass)}
      />
      <SliderRow
        settingKey="sessionBarOpacity"
        label={text.sessionBar}
        description={text.sessionBarDesc}
        min={SESSIONBAR_OPACITY_MIN}
        max={SESSIONBAR_OPACITY_MAX}
        step={5}
        fallback={light ? SESSIONBAR_OPACITY_DEFAULT.light : SESSIONBAR_OPACITY_DEFAULT.dark}
        format={(value) => `${value}%`}
        resetLabel={text.reset(text.sessionBar)}
      />
      <SliderRow
        settingKey="contrast"
        label={text.contrast}
        description={text.contrastDesc}
        min={CONTRAST_MIN}
        max={CONTRAST_MAX}
        step={5}
        fallback={CONTRAST_DEFAULT}
        format={(value) => `${value}%`}
        resetLabel={text.reset(text.contrast)}
      />
      <SettingsLine
        settingId="appearance-code-wrap"
        label={text.wrap}
        description={text.wrapDesc}
        control={<SettingsSwitch label={text.wrap} checked={codeWrap} onChange={setWrap} testId="v3-code-wrap-toggle" />}
      />
      <SettingsLine
        settingId="appearance-diff-whitespace"
        label={text.whitespace}
        description={text.whitespaceDesc}
        control={
          <SettingsSwitch
            label={text.whitespace}
            checked={ignoreWhitespace}
            onChange={(next) => void patchSettings({ diffIgnoreWhitespace: next }).catch(reportSaveFailure)}
            testId="v3-diff-whitespace-toggle"
          />
        }
      />
      <SliderRow
        settingKey="panelMotionMs"
        label={text.panel}
        description={text.panelDesc}
        min={PANEL_MOTION_MIN}
        max={PANEL_MOTION_MAX}
        step={50}
        fallback={PANEL_MOTION_DEFAULT}
        format={(value) => (value === 0 ? text.instant : `${value}ms`)}
        resetLabel={text.reset(text.panel)}
      />
    </SettingsCard>
  )
}
