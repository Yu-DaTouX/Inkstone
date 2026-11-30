import { lazy, Suspense, useSyncExternalStore, type JSX } from 'react'
import { useStore } from '../../state/store'

const WindowGradientBackdrop = lazy(() => import('./WindowGradientBackdrop'))
const REDUCED_TRANSPARENCY = '(prefers-reduced-transparency: reduce)'

function subscribeTransparency(listener: () => void): () => void {
  const media = matchMedia(REDUCED_TRANSPARENCY)
  media.addEventListener('change', listener)
  return () => media.removeEventListener('change', listener)
}

function reducedTransparency(): boolean {
  return matchMedia(REDUCED_TRANSPARENCY).matches
}

export function WindowGradientLayer(): JSX.Element | null {
  const on = useStore((s) => s.settings?.windowGlass === 'gradient')
  const reduced = useSyncExternalStore(subscribeTransparency, reducedTransparency, () => false)
  if (!on || reduced) return null
  return (
    <Suspense fallback={null}>
      <WindowGradientBackdrop />
    </Suspense>
  )
}
