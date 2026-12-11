import type { ReactElement } from 'react'
import { useI18n } from '../../../i18n'
import { HOME_PARAM_DEFAULTS, HOME_PARAM_RANGES, updateHomeParams, type HomeEffectParams } from '../../ambient/home-background'
import { Button, SettingsLine, SettingsSegmented, SettingsSelect, SettingsSlider } from '../coss/kit'

type RangeKey = keyof typeof HOME_PARAM_RANGES
type Target = 'dither' | 'dither-image' | 'dither-halftone' | 'image-dither' | 'image-halftone'

const TEXT = {
  'zh-CN': {
    shape: '图案',
    shapes: { warp: '流动', swirl: '漩涡', simplex: '云雾', ripple: '涟漪', wave: '波纹' },
    ink: '颜色',
    inks: { mono: '黑白', accent: '主题色', ember: '晚霞', cyan: '青', gray: '灰' },
    pixel: '像素大小',
    strength: '浓度',
    speed: '流动速度',
    speedDesc: '减少动态效果时静止。',
    sessionStrength: '会话里浓度',
    sessionStrengthDesc: '调低让文字更清楚。',
    sessionSpeed: '会话里流动速度',
    steps: '色阶',
    stepsDesc: '越少越像旧屏幕。',
    grid: '网格',
    grids: { hex: '六角', square: '方格' },
    dotShape: '点形状',
    dotShapes: { classic: '圆点', gooey: '融合', holes: '空心', soft: '柔边' },
    dotSize: '网点大小',
    contrast: '对比度',
    twinkle: '闪烁',
    twinkleDesc: '边缘和暗部的点各自明灭。',
    breath: '呼吸',
    breathDesc: '一道慢速明暗波。',
    scale: '画面大小',
    scaleDesc: '小于 100% 时四周留空。',
    offsetX: '水平位置',
    offsetY: '垂直位置',
    resetLabel: '效果参数',
    reset: '恢复默认'
  },
  'en-US': {
    shape: 'Pattern',
    shapes: { warp: 'Flow', swirl: 'Swirl', simplex: 'Mist', ripple: 'Ripple', wave: 'Wave' },
    ink: 'Color',
    inks: { mono: 'Mono', accent: 'Accent', ember: 'Ember', cyan: 'Cyan', gray: 'Gray' },
    pixel: 'Pixel size',
    strength: 'Strength',
    speed: 'Flow speed',
    speedDesc: 'Still with reduced motion.',
    sessionStrength: 'Strength in sessions',
    sessionStrengthDesc: 'Lower keeps text readable.',
    sessionSpeed: 'Flow speed in sessions',
    steps: 'Color steps',
    stepsDesc: 'Fewer looks retro.',
    grid: 'Grid',
    grids: { hex: 'Hex', square: 'Square' },
    dotShape: 'Dot shape',
    dotShapes: { classic: 'Round', gooey: 'Gooey', holes: 'Hollow', soft: 'Soft' },
    dotSize: 'Dot size',
    contrast: 'Contrast',
    twinkle: 'Twinkle',
    twinkleDesc: 'Edge and shadow dots flicker.',
    breath: 'Breathing',
    breathDesc: 'A slow wave of light.',
    scale: 'Image size',
    scaleDesc: 'Below 100% leaves space.',
    offsetX: 'Horizontal position',
    offsetY: 'Vertical position',
    resetLabel: 'Effect parameters',
    reset: 'Reset'
  }
} as const

type Text = (typeof TEXT)['zh-CN'] | (typeof TEXT)['en-US']

function RangeRow({ id, k, label, description, params, format }: { id: string; k: RangeKey; label: string; description?: string; params: HomeEffectParams; format: (v: number) => string }): ReactElement {
  const [min, max, step] = HOME_PARAM_RANGES[k]
  return (
    <SettingsLine
      settingId={id}
      label={label}
      description={description}
      fill
      control={
        <SettingsSlider
          label={label}
          min={min}
          max={max}
          step={step}
          value={params[k]}
          format={format}
          peek
          onChange={(value) => updateHomeParams({ [k]: value })}
          testId={`v3-home-param-${k}`}
        />
      }
    />
  )
}

const percent = (v: number): string => `${Math.round(v * 100)}%`
const signed = (v: number): string => `${v > 0 ? '+' : ''}${Math.round(v * 100)}`

function InkRow({ text, params }: { text: Text; params: HomeEffectParams }): ReactElement {
  return (
    <SettingsLine
      settingId="appearance-home-dither-ink"
      label={text.ink}
      fill
      control={
        <SettingsSelect
          label={text.ink}
          value={params.ink}
          testId="v3-home-ink"
          options={(['mono', 'accent', 'ember', 'cyan', 'gray'] as const).map((value) => ({ value, label: text.inks[value], testId: `v3-home-ink-${value}` }))}
          onChange={(ink) => updateHomeParams({ ink })}
        />
      }
    />
  )
}

function GridRow({ text, params, order }: { text: Text; params: HomeEffectParams; order: readonly ['hex', 'square'] | readonly ['square', 'hex'] }): ReactElement {
  return (
    <SettingsLine
      settingId="appearance-home-image-grid"
      label={text.grid}
      fill
      control={
        <SettingsSegmented
          label={text.grid}
          value={params.grid}
          options={order.map((value) => ({ value, label: text.grids[value], testId: `v3-home-grid-${value}` }))}
          onChange={(grid) => updateHomeParams({ grid })}
        />
      }
    />
  )
}

function PlacementRows({ text, params }: { text: Text; params: HomeEffectParams }): ReactElement {
  return (
    <>
      <RangeRow id="appearance-home-flow-scale" k="scale" label={text.scale} description={text.scaleDesc} params={params} format={percent} />
      <RangeRow id="appearance-home-flow-x" k="offsetX" label={text.offsetX} params={params} format={signed} />
      <RangeRow id="appearance-home-flow-y" k="offsetY" label={text.offsetY} params={params} format={signed} />
    </>
  )
}

function MotionRows({ text, params }: { text: Text; params: HomeEffectParams }): ReactElement {
  return (
    <>
      <RangeRow id="appearance-home-dither-strength" k="strength" label={text.strength} params={params} format={percent} />
      <RangeRow id="appearance-home-dither-speed" k="speed" label={text.speed} description={text.speedDesc} params={params} format={percent} />
      <RangeRow id="appearance-home-session-strength" k="sessionStrength" label={text.sessionStrength} description={text.sessionStrengthDesc} params={params} format={percent} />
      <RangeRow id="appearance-home-session-speed" k="sessionSpeed" label={text.sessionSpeed} params={params} format={percent} />
    </>
  )
}

export function HomeEffectSettings({ target, params, preset }: { target: Target; params: HomeEffectParams; preset?: Partial<HomeEffectParams> }): ReactElement {
  const { lang } = useI18n()
  const text = TEXT[lang === 'en-US' ? 'en-US' : 'zh-CN']
  return (
    <>
      {target === 'dither' ? (
        <>
          <SettingsLine
            settingId="appearance-home-dither-shape"
            label={text.shape}
            fill
            control={
              <SettingsSelect
                label={text.shape}
                value={params.shape}
                testId="v3-home-shape"
                options={(['warp', 'swirl', 'simplex', 'ripple', 'wave'] as const).map((value) => ({ value, label: text.shapes[value], testId: `v3-home-shape-${value}` }))}
                onChange={(shape) => updateHomeParams({ shape })}
              />
            }
          />
          <InkRow text={text} params={params} />
          <RangeRow id="appearance-home-dither-pixel" k="pixel" label={text.pixel} params={params} format={(v) => `${v}px`} />
          <MotionRows text={text} params={params} />
        </>
      ) : null}
      {target === 'dither-image' ? (
        <>
          <RangeRow id="appearance-home-dither-pixel" k="pixel" label={text.pixel} params={params} format={(v) => `${v}px`} />
          <RangeRow id="appearance-home-image-steps" k="colorSteps" label={text.steps} description={text.stepsDesc} params={params} format={(v) => String(v)} />
          <PlacementRows text={text} params={params} />
          <MotionRows text={text} params={params} />
        </>
      ) : null}
      {target === 'dither-halftone' ? (
        <>
          <InkRow text={text} params={params} />
          <SettingsLine
            settingId="appearance-home-dot-shape"
            label={text.dotShape}
            fill
            control={
              <SettingsSelect
                label={text.dotShape}
                value={params.dotShape}
                testId="v3-home-dot"
                options={(['classic', 'gooey', 'holes', 'soft'] as const).map((value) => ({ value, label: text.dotShapes[value], testId: `v3-home-dot-${value}` }))}
                onChange={(dotShape) => updateHomeParams({ dotShape })}
              />
            }
          />
          <GridRow text={text} params={params} order={['square', 'hex']} />
          <RangeRow id="appearance-home-image-dot" k="dotSize" label={text.dotSize} params={params} format={percent} />
          <RangeRow id="appearance-home-image-contrast" k="contrast" label={text.contrast} params={params} format={percent} />
          <RangeRow id="appearance-home-flow-twinkle" k="twinkle" label={text.twinkle} description={text.twinkleDesc} params={params} format={percent} />
          <RangeRow id="appearance-home-flow-breath" k="breath" label={text.breath} description={text.breathDesc} params={params} format={percent} />
          <PlacementRows text={text} params={params} />
          <MotionRows text={text} params={params} />
        </>
      ) : null}
      {target === 'image-dither' ? (
        <>
          <RangeRow id="appearance-home-image-pixel" k="pixel" label={text.pixel} params={params} format={(v) => `${v}px`} />
          <RangeRow id="appearance-home-image-steps" k="colorSteps" label={text.steps} description={text.stepsDesc} params={params} format={(v) => String(v)} />
        </>
      ) : null}
      {target === 'image-halftone' ? (
        <>
          <GridRow text={text} params={params} order={['hex', 'square']} />
          <RangeRow id="appearance-home-image-dot" k="dotSize" label={text.dotSize} params={params} format={percent} />
          <RangeRow id="appearance-home-image-contrast" k="contrast" label={text.contrast} params={params} format={percent} />
        </>
      ) : null}
      <SettingsLine
        settingId="appearance-home-params-reset"
        label={text.resetLabel}
        control={
          <Button variant="outline" size="sm" onClick={() => updateHomeParams({ ...HOME_PARAM_DEFAULTS, ...preset })} data-testid="v3-home-params-reset">
            {text.reset}
          </Button>
        }
      />
    </>
  )
}
