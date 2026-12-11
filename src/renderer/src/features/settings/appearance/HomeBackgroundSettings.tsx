import { useState, type ReactElement } from 'react'
import { Flower, ImagePlus, Palette, Trash2 } from '../../../ui/icons'
import { useI18n } from '../../../i18n'
import { useStore } from '../../../state/store'
import { asciiBackgroundEnabled, asciiBackgroundPatch } from '../../ambient/ascii-field-model'
import { BLOSSOM_PARAMS, BUILTIN_BLOSSOM, BUILTIN_PAINTING, HOME_BLUR_MAX, updateHomeParams, homeBackgroundMode, homeImageSource, shrinkImage, updateHomeBackground, useHomeBackground, type HomeBackgroundMode } from '../../ambient/home-background'
import { Button, SettingsCard, SettingsLine, SettingsSegmented, SettingsSelect, SettingsSlider } from '../coss/kit'
import { HomeEffectSettings } from './HomeEffectSettings'

interface HomeBackgroundText {
  group: string
  mode: string
  modeDesc: string
  ascii: string
  dither: string
  image: string
  none: string
  picture: string
  pictureDesc: string
  flowPicture: string
  flowPictureDesc: string
  blossom: string
  flowStyle: string
  flowStyleDesc: string
  choose: string
  replace: string
  remove: string
  painting: string
  fade: string
  fadeDesc: string
  blur: string
  blurDesc: string
  tone: string
  toneDesc: string
  tonePage: string
  toneDark: string
  toneLight: string
  effect: string
  effectDesc: string
  effectNone: string
  effectDither: string
  effectHalftone: string
  failed: string
}

const TEXT: Record<'zh-CN' | 'en-US', HomeBackgroundText> = {
  'zh-CN': {
    group: '背景设置',
    mode: '背景',
    modeDesc: '图片只留在这台电脑上，会话里会再淡一些。',
    ascii: '动态字符',
    dither: '动态网点',
    image: '图片',
    none: '无',
    picture: '背景图片',
    pictureDesc: '支持 PNG、JPG、WebP、GIF、BMP，过大的图片会自动缩小。',
    flowPicture: '用图片',
    flowPictureDesc: '网点按图片明暗排布并缓缓流动；不选则用图案。',
    blossom: '用花簇',
    flowStyle: '风格',
    flowStyleDesc: '抖动保留细节，网点是圆点。顺纹沿图片纹理轻摆，会话里仍用抖动。',
    choose: '选择图片',
    replace: '更换图片',
    remove: '移除',
    painting: '用内置画作',
    fade: '遮罩强度',
    fadeDesc: '越大文字越清楚；会话里会再深一半。',
    blur: '虚化',
    blurDesc: '把图片模糊开，0 为原图。',
    tone: '遮罩颜色',
    toneDesc: '跟随底色时浅色主题偏白、深色主题偏黑。',
    tonePage: '跟随底色',
    toneDark: '黑',
    toneLight: '白',
    effect: '效果',
    effectDesc: '抖动把图片变成像素网点，网点按明暗换成大小不一的圆点。',
    effectNone: '原图',
    effectDither: '抖动',
    effectHalftone: '网点',
    failed: '图片读取失败'
  },
  'en-US': {
    group: 'Background settings',
    mode: 'Background',
    modeDesc: 'Stored locally; fainter in sessions.',
    ascii: 'Drifting characters',
    dither: 'Dither',
    image: 'Image',
    none: 'None',
    picture: 'Background image',
    pictureDesc: 'PNG, JPG, WebP, GIF or BMP. Large images are scaled down.',
    flowPicture: 'Image',
    flowPictureDesc: 'Dots follow the image and drift slowly; without one, a pattern is used.',
    blossom: 'Use blossoms',
    flowStyle: 'Style',
    flowStyleDesc: 'Dither keeps detail; halftone uses round dots. Texture Flow follows image texture on the home screen and uses Dither in sessions.',
    choose: 'Choose image',
    replace: 'Replace image',
    remove: 'Remove',
    painting: 'Use built-in painting',
    fade: 'Mask strength',
    fadeDesc: 'Higher keeps text clearer; sessions deepen it halfway.',
    blur: 'Blur',
    blurDesc: 'Softens the image; 0 keeps it sharp.',
    tone: 'Mask color',
    toneDesc: 'Page color is light in the light theme and dark in the dark theme.',
    tonePage: 'Page color',
    toneDark: 'Black',
    toneLight: 'White',
    effect: 'Effect',
    effectDesc: 'Dither turns the image into pixel dots; halftone sizes round dots by brightness.',
    effectNone: 'Original',
    effectDither: 'Dither',
    effectHalftone: 'Halftone',
    failed: 'Could not read the image'
  }
}

export function HomeBackgroundSettings(): ReactElement {
  const { lang, t } = useI18n()
  const text = TEXT[lang === 'en-US' ? 'en-US' : 'zh-CN']
  const settings = useStore((s) => s.settings)
  const patchSettings = useStore((s) => s.patchSettings)
  const background = useHomeBackground()
  const asciiOn = asciiBackgroundEnabled(settings)
  const [picked, setPicked] = useState<HomeBackgroundMode | null>(null)
  const mode = picked ?? homeBackgroundMode(background, asciiOn)
  const [busy, setBusy] = useState(false)

  const choose = (next: HomeBackgroundMode): void => {
    setPicked(next === 'image' && !background.image ? 'image' : null)
    if (next !== 'image' || background.image) updateHomeBackground({ mode: next })
    if ((next === 'ascii') !== asciiOn) void patchSettings(asciiBackgroundPatch(next === 'ascii')).catch(() => undefined)
  }

  const flowing = mode === 'dither' && background.flowImage && !!background.image
  const shown = mode === 'dither' ? (flowing ? background.image : null) : background.image

  const pickImage = async (): Promise<void> => {
    setBusy(true)
    try {
      const [file] = await window.yan.pickImages()
      if (!file) return
      const image = await shrinkImage(`data:${file.mimeType};base64,${file.data}`)
      updateHomeBackground(mode === 'dither' ? { mode: 'dither', image, flowImage: true } : { mode: 'image', image })
      setPicked(null)
      if (asciiOn) void patchSettings(asciiBackgroundPatch(false)).catch(() => undefined)
    } catch (error) {
      useStore.getState().notify('error', `${text.failed}：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const usePainting = (): void => {
    updateHomeBackground(mode === 'dither' ? { image: BUILTIN_PAINTING, flowImage: true } : { mode: 'image', image: BUILTIN_PAINTING, effect: 'dither', fade: 0.2, tone: 'page' })
    setPicked(null)
    if (asciiOn) void patchSettings(asciiBackgroundPatch(false)).catch(() => undefined)
  }

  const useBlossom = (): void => {
    updateHomeBackground({ mode: 'dither', image: BUILTIN_BLOSSOM, flowImage: true, flowStyle: background.flowStyle === 'texture' ? 'texture' : 'halftone' })
    updateHomeParams(BLOSSOM_PARAMS)
    setPicked(null)
    if (asciiOn) void patchSettings(asciiBackgroundPatch(false)).catch(() => undefined)
  }

  const removeImage = (): void => {
    updateHomeBackground(mode === 'dither' ? { flowImage: false } : { image: null, mode: 'none' })
    setPicked(null)
  }

  return (
    <SettingsCard title={text.group}>
      <SettingsLine
        settingId="appearance-ascii-background"
        label={text.mode}
        description={text.modeDesc}
        fill
        control={
          <SettingsSelect
            label={text.mode}
            value={mode}
            testId="v3-home-bg-mode"
            options={[
              { value: 'ascii', label: text.ascii, testId: 'v3-home-bg-ascii' },
              { value: 'dither', label: text.dither, testId: 'v3-home-bg-dither' },
              { value: 'image', label: text.image, testId: 'v3-home-bg-image' },
              { value: 'none', label: text.none, testId: 'v3-home-bg-none' }
            ]}
            onChange={choose}
          />
        }
      />
      {mode === 'image' || mode === 'dither' ? (
        <SettingsLine
          settingId={mode === 'dither' ? 'appearance-home-dither-image' : 'appearance-home-image'}
          label={mode === 'dither' ? text.flowPicture : text.picture}
          description={mode === 'dither' ? text.flowPictureDesc : text.pictureDesc}
          control={shown ? <img className="h-8 w-13 shrink-0 rounded-md object-cover ring-1 ring-border" src={homeImageSource(shown)} alt="" data-testid="v3-home-bg-thumb" /> : undefined}
          actions={
            <>
              <Button variant="outline" size="sm" loading={busy} onClick={() => void pickImage()} data-testid="v3-home-bg-choose">
                <ImagePlus className="size-3.5" aria-hidden="true" />
                {shown ? text.replace : text.choose}
              </Button>
              {shown !== BUILTIN_PAINTING ? (
                <Button variant="outline" size="sm" onClick={usePainting} data-testid="v3-home-bg-painting">
                  <Palette className="size-3.5" aria-hidden="true" />
                  {text.painting}
                </Button>
              ) : null}
              {mode === 'dither' && shown !== BUILTIN_BLOSSOM ? (
                <Button variant="outline" size="sm" onClick={useBlossom} data-testid="v3-home-bg-blossom">
                  <Flower className="size-3.5" aria-hidden="true" />
                  {text.blossom}
                </Button>
              ) : null}
              {shown ? (
                <Button variant="outline" size="sm" onClick={removeImage} data-testid="v3-home-bg-remove">
                  <Trash2 className="size-3.5" aria-hidden="true" />
                  {text.remove}
                </Button>
              ) : null}
            </>
          }
        />
      ) : null}
      {flowing ? (
        <SettingsLine
          settingId="appearance-home-flow-style"
          label={text.flowStyle}
          description={text.flowStyleDesc}
          fill
          control={
            <SettingsSegmented
              label={text.flowStyle}
              value={background.flowStyle}
              options={[
                { value: 'dither', label: text.effectDither, testId: 'v3-home-flow-dither' },
                { value: 'texture', label: t('settings.appearance.flowTexture'), testId: 'v3-home-flow-texture' },
                { value: 'halftone', label: text.effectHalftone, testId: 'v3-home-flow-halftone' }
              ]}
              onChange={(flowStyle) => updateHomeBackground({ flowStyle })}
            />
          }
        />
      ) : null}
      {mode === 'dither' ? <HomeEffectSettings target={!flowing ? 'dither' : background.flowStyle === 'halftone' ? 'dither-halftone' : 'dither-image'} params={background.params} preset={flowing && background.image === BUILTIN_BLOSSOM ? BLOSSOM_PARAMS : undefined} /> : null}
      {mode === 'image' && background.image ? (
        <>
          <SettingsLine
            settingId="appearance-home-image-effect"
            label={text.effect}
            description={text.effectDesc}
            fill
            control={
              <SettingsSegmented
                label={text.effect}
                value={background.effect}
                options={[
                  { value: 'none', label: text.effectNone, testId: 'v3-home-bg-effect-none' },
                  { value: 'dither', label: text.effectDither, testId: 'v3-home-bg-effect-dither' },
                  { value: 'halftone', label: text.effectHalftone, testId: 'v3-home-bg-effect-halftone' }
                ]}
                onChange={(effect) => updateHomeBackground({ effect })}
              />
            }
          />
          {background.effect !== 'none' ? <HomeEffectSettings target={background.effect === 'dither' ? 'image-dither' : 'image-halftone'} params={background.params} /> : null}
          {background.effect === 'none' ? (
            <SettingsLine
              settingId="appearance-home-image-blur"
              label={text.blur}
              description={text.blurDesc}
              fill
              control={
                <SettingsSlider
                  label={text.blur}
                  min={0}
                  max={HOME_BLUR_MAX}
                  step={2}
                  value={background.blur}
                  format={(value) => `${value}px`}
                  peek
                  onChange={(blur) => updateHomeBackground({ blur })}
                  testId="v3-home-bg-blur"
                />
              }
            />
          ) : null}
          <SettingsLine
            settingId="appearance-home-image-tone"
            label={text.tone}
            description={text.toneDesc}
            fill
            control={
              <SettingsSegmented
                label={text.tone}
                value={background.tone}
                options={[
                  { value: 'page', label: text.tonePage, testId: 'v3-home-bg-tone-page' },
                  { value: 'dark', label: text.toneDark, testId: 'v3-home-bg-tone-dark' },
                  { value: 'light', label: text.toneLight, testId: 'v3-home-bg-tone-light' }
                ]}
                onChange={(tone) => updateHomeBackground({ tone })}
              />
            }
          />
          <SettingsLine
            settingId="appearance-home-image-fade"
            label={text.fade}
            description={text.fadeDesc}
            fill
            control={
              <SettingsSlider
                label={text.fade}
                min={0}
                max={0.9}
                step={0.05}
                value={background.fade}
                format={(value) => `${Math.round(value * 100)}%`}
                peek
                onChange={(fade) => updateHomeBackground({ fade })}
                testId="v3-home-bg-fade"
              />
            }
          />
        </>
      ) : null}
    </SettingsCard>
  )
}
