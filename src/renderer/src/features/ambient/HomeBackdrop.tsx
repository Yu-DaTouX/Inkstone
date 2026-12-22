import { lazy, memo, Suspense, useLayoutEffect, useState, type CSSProperties, type JSX, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { homeBackgroundMode, homeImageSource, useHomeBackground, type HomeMaskTone } from './home-background'
import './ambient.css'

const ShaderBackdrop = lazy(() => import('./ShaderBackdrop'))
const UsageLandscape = lazy(() => import('./UsageLandscape').then((m) => ({ default: m.UsageLandscape })))

const MASK_COLOR: Record<HomeMaskTone, string> = { page: 'var(--bg)', dark: 'black', light: 'white' }

const SESSION_FADE_SHARE = 0.5

function sessionFade(fade: number): number {
  return fade + (1 - fade) * SESSION_FADE_SHARE
}

function useMainLayer(enabled: boolean): HTMLElement | null {
  const [target, setTarget] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    setTarget(enabled ? document.querySelector<HTMLElement>('.v3-main') : null)
  }, [enabled])
  return target
}

function Lifted({ target, children }: { target: HTMLElement | null; children: ReactNode }): JSX.Element {
  return target ? createPortal(<div className="v3-home-layer" aria-hidden>{children}</div>, target) : <>{children}</>
}

export const HomeBackdrop = memo(function HomeBackdrop({ active, asciiEnabled, lift = false }: { active: boolean; asciiEnabled: boolean; lift?: boolean }): JSX.Element {
  const background = useHomeBackground()
  const mode = homeBackgroundMode(background, asciiEnabled)
  const flowStyle = !active && background.flowStyle === 'texture' ? 'dither' : background.flowStyle
  const shaded = mode === 'image' && background.image && background.effect !== 'none'
  const ditherVisible = mode === 'dither' && (active || background.params.sessionStrength > 0)
  const target = useMainLayer(lift && (ditherVisible || (mode === 'image' && !!background.image)))
  return (
    <>
      {mode === 'ascii' ? (
        <Suspense fallback={null}>
          <UsageLandscape active={active} enabled />
        </Suspense>
      ) : null}
      <Lifted target={target}>
      {ditherVisible ? (
        <div
          className="v3-home-image"
          aria-hidden
          data-kind="dither"
          data-in-session={active ? undefined : ''}
          style={{ '--home-fade': 0, '--home-mask': 'var(--bg)', '--home-strength': active ? background.params.strength : background.params.sessionStrength } as CSSProperties}
          data-testid="v3-home-dither"
        >
          <Suspense fallback={null}>
            <ShaderBackdrop kind="dither" image={background.flowImage && background.image ? homeImageSource(background.image) : null} flowStyle={flowStyle} params={active ? background.params : { ...background.params, speed: background.params.sessionSpeed }} animate />
          </Suspense>
        </div>
      ) : null}
      {mode === 'image' && background.image ? (
        <div
          className="v3-home-image"
          aria-hidden
          data-in-session={active ? undefined : ''}
          data-blur={background.blur > 0 ? '' : undefined}
          data-effect={shaded ? background.effect : undefined}
          style={{
            '--home-src': `url("${homeImageSource(background.image)}")`,
            '--home-fade': active ? background.fade : sessionFade(background.fade),
            '--home-blur': `${background.blur}px`,
            '--home-mask': MASK_COLOR[background.tone]
          } as CSSProperties}
          data-testid="v3-home-image"
        >
          {shaded ? (
            <Suspense fallback={null}>
              <ShaderBackdrop kind="image" image={homeImageSource(background.image)} effect={background.effect} params={background.params} animate={false} />
            </Suspense>
          ) : null}
        </div>
      ) : null}
      </Lifted>
    </>
  )
})
