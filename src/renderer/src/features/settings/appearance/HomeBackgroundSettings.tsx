import { useState, type ReactElement, type ReactNode } from 'react'
import { ImagePlus, RotateCcw, X } from '../../../ui/icons'
import { useI18n } from '../../../i18n'
import { useStore } from '../../../state/store'
import { asciiBackgroundEnabled, asciiBackgroundPatch } from '../../ambient/ascii-field-model'
import { BLOSSOM_PARAMS, BUILTIN_BLOSSOM, BUILTIN_PAINTING, HOME_BACKGROUND_DEFAULT, HOME_BLUR_MAX, updateHomeParams, homeBackgroundMode, homeImageSource, resetHomeBackground, shrinkImage, updateHomeBackground, useHomeBackground, type HomeBackgroundMode } from '../../ambient/home-background'
import { Button, SettingsCard, SettingsFold, SettingsLine, SettingsSegmented, SettingsSelect, SettingsSlider } from '../coss/kit'
import { cn } from '../../../ui-coss/cn'
import { HomeEffectSettings } from './HomeEffectSettings'

/** 图片候选块：缩略图本身就是按钮，选中的那块有描边；名字放在提示里 */
function ImageTile({ label, src, selected, busy, onClick, testId, thumbTestId, children }: { label: string; src?: string; selected?: boolean; busy?: boolean; onClick: () => void; testId: string; thumbTestId?: string; children?: ReactNode }): ReactElement {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={selected ?? false}
      disabled={busy}
      onClick={onClick}
      data-testid={testId}
      className={cn(
        'relative flex h-8 w-11 shrink-0 items-center justify-center overflow-hidden rounded-md text-muted-foreground outline-none transition-shadow focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:opacity-60',
        src ? 'ring-1 ring-border' : 'border border-border border-dashed hover:text-foreground',
        selected && 'ring-2 ring-primary'
      )}
    >
      {src ? <img className="size-full object-cover" src={src} alt="" data-testid={thumbTestId} /> : children}
    </button>
  )
}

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
  tone: string
  tonePage: string
  toneDark: string
  toneLight: string
  effect: string
  effectNone: string
  effectDither: string
  effectHalftone: string
  fine: string
  reset: string
  failed: string
}

const TEXT: Record<'zh-CN' | 'en-US', HomeBackgroundText> = {
  'zh-CN': {
    group: '背景设置',
    mode: '背景',
    modeDesc: '图片只存在本机。',
    ascii: '动态字符',
    dither: '动态网点',
    image: '图片',
    none: '无',
    picture: '背景图片',
    pictureDesc: 'PNG、JPG、WebP、GIF、BMP。',
    flowPicture: '用图片',
    flowPictureDesc: '不选则用图案。',
    blossom: '用花簇',
    flowStyle: '风格',
    flowStyleDesc: '会话里仍用抖动。',
    choose: '选择图片',
    replace: '更换图片',
    remove: '移除',
    painting: '用内置画作',
    fade: '遮罩强度',
    fadeDesc: '会话里再深一半。',
    blur: '虚化',
    tone: '遮罩颜色',
    tonePage: '跟随底色',
    toneDark: '黑',
    toneLight: '白',
    effect: '效果',
    effectNone: '原图',
    effectDither: '抖动',
    effectHalftone: '网点',
    fine: '背景细调',
    reset: '恢复默认背景',
    failed: '图片读取失败'
  },
  'en-US': {
    group: 'Background settings',
    mode: 'Background',
    modeDesc: 'Images stay on this computer.',
    ascii: 'Drifting characters',
    dither: 'Dither',
    image: 'Image',
    none: 'None',
    picture: 'Background image',
    pictureDesc: 'PNG, JPG, WebP, GIF or BMP.',
    flowPicture: 'Image',
    flowPictureDesc: 'Without one, a pattern is used.',
    blossom: 'Use blossoms',
    flowStyle: 'Style',
    flowStyleDesc: 'Sessions use Dither.',
    choose: 'Choose image',
    replace: 'Replace image',
    remove: 'Remove',
    painting: 'Use built-in painting',
    fade: 'Mask strength',
    fadeDesc: 'Deeper by half in sessions.',
    blur: 'Blur',
    tone: 'Mask color',
    tonePage: 'Page color',
    toneDark: 'Black',
    toneLight: 'White',
    effect: 'Effect',
    effectNone: 'Original',
    effectDither: 'Dither',
    effectHalftone: 'Halftone',
    fine: 'Fine-tune background',
    reset: 'Reset background',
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
  const custom = shown && shown !== BUILTIN_PAINTING && shown !== BUILTIN_BLOSSOM ? shown : null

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

  const resetAll = (): void => {
    resetHomeBackground()
    setPicked(null)
    if (!asciiOn) void patchSettings(asciiBackgroundPatch(true)).catch(() => undefined)
  }
  const pristine = background === HOME_BACKGROUND_DEFAULT && asciiOn && picked === null

  return (
    <>
      <SettingsCard
        title={text.group}
        actions={
          <Button variant="ghost" size="sm" disabled={pristine} onClick={resetAll} data-testid="v3-home-bg-reset">
            <RotateCcw className="size-3.5" aria-hidden="true" />
            {text.reset}
          </Button>
        }
      >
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
            control={
              <div className="flex items-center gap-1.5" role="group" aria-label={mode === 'dither' ? text.flowPicture : text.picture}>
                <ImageTile label={text.painting} src={homeImageSource(BUILTIN_PAINTING)} selected={shown === BUILTIN_PAINTING} onClick={usePainting} testId="v3-home-bg-painting" />
                {mode === 'dither' ? <ImageTile label={text.blossom} src={homeImageSource(BUILTIN_BLOSSOM)} selected={shown === BUILTIN_BLOSSOM} onClick={useBlossom} testId="v3-home-bg-blossom" /> : null}
                {custom ? (
                  <ImageTile label={text.replace} src={homeImageSource(custom)} selected busy={busy} onClick={() => void pickImage()} testId="v3-home-bg-choose" thumbTestId="v3-home-bg-thumb" />
                ) : (
                  <ImageTile label={text.choose} busy={busy} onClick={() => void pickImage()} testId="v3-home-bg-choose">
                    <ImagePlus className="size-4" aria-hidden="true" />
                  </ImageTile>
                )}
                <Button variant="ghost" size="icon-sm" disabled={!shown} onClick={removeImage} aria-label={text.remove} title={text.remove} data-testid="v3-home-bg-remove">
                  <X className="size-3.5" aria-hidden="true" />
                </Button>
              </div>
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
        {mode === 'image' && background.image ? (
          <SettingsLine
            settingId="appearance-home-image-effect"
            label={text.effect}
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
        ) : null}
      </SettingsCard>
      {mode === 'dither' || (mode === 'image' && background.image) ? (
        <SettingsFold label={text.fine} testId="v3-home-bg-fine">
          <SettingsCard>
            {mode === 'dither' ? <HomeEffectSettings target={!flowing ? 'dither' : background.flowStyle === 'halftone' ? 'dither-halftone' : 'dither-image'} params={background.params} preset={flowing && background.image === BUILTIN_BLOSSOM ? BLOSSOM_PARAMS : undefined} /> : null}
            {mode === 'image' && background.image ? (
              <>
                {background.effect !== 'none' ? <HomeEffectSettings target={background.effect === 'dither' ? 'image-dither' : 'image-halftone'} params={background.params} /> : null}
                {background.effect === 'none' ? (
                  <SettingsLine
                    settingId="appearance-home-image-blur"
                    label={text.blur}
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
        </SettingsFold>
      ) : null}
    </>
  )
}
