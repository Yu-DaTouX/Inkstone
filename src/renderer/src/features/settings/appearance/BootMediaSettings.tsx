import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { useI18n } from '../../../i18n'
import { BOOT_ACCEPT, bootMedia, bootOptions, isBootVideo, mountBootMedia, readBootOptions, saveBootOptions, type BootMedia, type BootOptions } from '../../../lib/boot-media'
import { cloneBootMark } from '../../../lib/boot-splash'
import { useReducedMotion } from '../../../ui/motion-hooks'
import { Button, SettingsLine, SettingsSegmented, SettingsSlider, SettingsSwitch } from '../coss/kit'
import { importBootMedia } from './import-boot-media'
import './boot-media-settings.css'

function Preview({ media, options, dark, reduced, replay, onError }: {
  media: BootMedia | null
  options: BootOptions
  dark: boolean
  reduced: boolean
  replay: number
  onError: () => void
}): ReactElement {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const host = ref.current
    if (!host) return
    let release: (() => void) | undefined
    let timer: number | undefined
    let fade: Animation | undefined
    const ready = (): void => {
      if (reduced) return
      // 预览只播放一轮，设置页停留在后台时不持续解码视频或动图。
      timer = window.setTimeout(() => {
        fade = host.animate([{ opacity: 1 }, { opacity: 0 }, { opacity: 1 }], { duration: 440 })
        timer = window.setTimeout(() => {
          release?.()
          if (media) release = mountBootMedia(host, media, options, true, () => {}, onError)
        }, 220)
      }, 1100)
    }
    if (media) release = mountBootMedia(host, media, options, reduced, ready, onError)
    else {
      const mark = cloneBootMark()
      if (mark) host.replaceChildren(mark)
      ready()
    }
    return () => {
      clearTimeout(timer)
      fade?.cancel()
      release?.()
      host.replaceChildren()
    }
  }, [media, options, reduced, replay, onError])
  return <div className="boot-preview" data-dark={dark} data-testid="boot-preview"><div ref={ref} aria-hidden="true" /></div>
}

export function BootMediaSettings(): ReactElement {
  const en = useI18n().lang === 'en-US'
  const reduced = useReducedMotion()
  const [options, setOptions] = useState(readBootOptions)
  const [media, setMedia] = useState<BootMedia | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === 'dark')
  const [replay, setReplay] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const title = en ? 'Custom startup animation' : '自定义启动动画'
  const effect = en ? 'Entrance' : '入场效果'
  const fit = en ? 'Video fit' : '视频画面'
  const size = en ? 'Size' : '大小'
  const failed = en ? 'Could not save the startup animation.' : '启动动画保存失败。'
  const invalid = en ? 'Cannot read this file. Try another image or an H.264 MP4 / VP9 WebM.' : '无法读取素材，请换一张图片或使用 H.264 MP4、VP9 WebM 视频。'
  const limits = en ? 'MP4, WebM ≤ 20 MB · PNG, JPG, GIF, WebP ≤ 5 MB' : 'MP4、WebM ≤ 20 MB · PNG、JPG、GIF、WebP ≤ 5 MB'
  const video = media && isBootVideo(media.file)
  const previewFailed = useCallback(() => setError(invalid), [invalid])

  useEffect(() => {
    if (!options.enabled) return
    let active = true
    setBusy(true)
    void bootMedia().then((value) => {
      if (active) setMedia(value)
    }).catch(() => { if (active) setError(invalid) }).finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [options.enabled, invalid])

  function change(patch: Partial<BootOptions>): void {
    const next = { ...options, ...patch }
    try {
      saveBootOptions(next)
      setOptions(next)
      setError('')
    } catch { setError(failed) }
  }

  async function replace(file: File | null): Promise<void> {
    setBusy(true)
    setError('')
    let next: BootMedia | null
    try {
      next = file ? await importBootMedia(file) : null
    } catch (err) {
      const reason = err instanceof Error ? err.message : ''
      if (reason === 'size') setError((en ? 'File too large. ' : '素材过大。') + limits)
      else if (reason === 'resolution') setError(en ? 'Reduce the resolution to 16 megapixels or less.' : '请将素材分辨率降至 1600 万像素以内。')
      else setError(invalid)
      setBusy(false)
      return
    }
    try {
      await bootMedia(next)
      setMedia(next)
      if (!file) change(bootOptions())
    } catch { setError(failed) } finally { setBusy(false) }
  }

  return <SettingsLine
    settingId="appearance-boot-media"
    label={title}
    description={en ? 'Use a local video, GIF or image. Turn off to restore the default without removing the file.' : '用本地视频、动图或图片替换开屏。关闭后恢复默认描边，保留素材。'}
    control={<SettingsSwitch label={title} checked={options.enabled} disabled={busy} onChange={(enabled) => change({ enabled })} testId="boot-toggle" />}
    body={options.enabled || error ? <>
      {options.enabled && <div className="boot-settings">
        <div className="flex min-w-0 flex-col gap-2">
          <SettingsSegmented label={en ? 'Preview theme' : '预览主题'} value={dark ? 'dark' : 'light'} options={[
            { value: 'light', label: en ? 'Light' : '浅色' }, { value: 'dark', label: en ? 'Dark' : '深色' }
          ]} onChange={(value) => setDark(value === 'dark')} />
          <Preview media={media} options={options} dark={dark} reduced={reduced} replay={replay} onError={previewFailed} />
          <Button size="sm" variant="outline" data-testid="boot-replay" disabled={busy || reduced} onClick={() => setReplay((n) => n + 1)}>{en ? 'Simulate startup' : '模拟启动'}</Button>
        </div>
        <div className="flex min-w-0 flex-col gap-2 text-xs">
          <input hidden type="file" ref={input} data-testid="boot-input" accept={BOOT_ACCEPT} onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) void replace(file)
          }} />
          <Button size="sm" variant="outline" data-testid="boot-pick" disabled={busy} onClick={() => input.current?.click()}>
            {media ? (en ? 'Replace file' : '更换素材') : (en ? 'Choose video or image' : '选择视频、动图或图片')}
          </Button>
          {media && <span className="truncate" title={media.name}>{media.name}</span>}
          <span className="text-muted-foreground">{limits}</span>
          {media && !reduced && <><span>{effect}</span><SettingsSegmented<BootOptions['effect']> label={effect} value={options.effect} options={[
            { value: 'fade', label: en ? 'Fade' : '淡入' }, { value: 'zoom', label: en ? 'Zoom' : '微缩放' }, { value: 'none', label: en ? 'None' : '无' }
          ]} onChange={(value) => change({ effect: value })} /></>}
          {media && (video ? <><span>{fit}</span><SettingsSegmented<BootOptions['fit']> label={fit} value={options.fit} options={[
            { value: 'cover', label: en ? 'Fill' : '铺满' }, { value: 'contain', label: en ? 'Fit' : '完整显示' }
          ]} onChange={(value) => change({ fit: value })} /></> : <><span>{size}</span><SettingsSlider label={size} min={65} max={145} step={5} value={options.size} format={(value) => `${value}%`} onChange={(value) => change({ size: value })} /></>)}
          <span className="text-muted-foreground">{reduced ? (en ? 'Reduced motion: first frame only.' : '已开启减少动效，仅显示首帧。') : (en ? 'Muted. Ends when the app is ready.' : '静音播放，主界面就绪后自动收尾。')}</span>
          <Button size="sm" variant="ghost" data-testid="boot-reset" disabled={busy} onClick={() => void replace(null)}>{en ? 'Remove file and reset' : '移除素材并恢复默认'}</Button>
        </div>
      </div>}
      {error && <div className="text-destructive text-xs" role="alert">{error}</div>}
    </> : null}
  />
}
