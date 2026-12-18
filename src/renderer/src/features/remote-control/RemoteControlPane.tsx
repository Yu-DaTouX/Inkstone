import { useCallback, useEffect, useRef, useState, type JSX } from 'react'
import { useT } from '../../i18n'
import { EmptyState, Spinner } from '../../ui'
import type { NativeBounds } from '../browser/bounds'
import { useBrowserBoundsSync, useBrowserOverlayBlocker } from '../browser/use-browser-surface'

// 右栏里「查看这台电脑」：主进程把随包的网页版放在一块原生视图里，这里只量位置。
// 原生视图盖在页面上面，菜单、对话框和它重叠时先收起来
const setControlBounds = (bounds: NativeBounds): Promise<void> => window.yan.remote.controlBounds(bounds)

export function RemoteControlPane({ computerId, visible }: { computerId: string; visible: boolean }): JSX.Element {
  const t = useT()
  const viewportRef = useRef<HTMLDivElement>(null)
  const [shownId, setShownId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [blocked, setBlocked] = useState(false)

  useEffect(() => {
    if (!visible) return
    let alive = true
    setError('')
    void window.yan.remote.showControl(computerId).then(
      (res) => {
        if (!alive) return
        if (res.ok) setShownId(computerId)
        else setError(res.error ?? t('devices.controlOpenFailed'))
      },
      (err: unknown) => {
        if (alive) setError(err instanceof Error ? err.message : String(err))
      }
    )
    return () => {
      alive = false
      setShownId(null)
    }
  }, [computerId, visible, t])

  const acquire = useCallback((): (() => void) => {
    setBlocked(true)
    return () => setBlocked(false)
  }, [])
  useBrowserOverlayBlocker(visible, viewportRef, acquire)

  const active = visible && !blocked && shownId === computerId
  useBrowserBoundsSync(active, viewportRef, setControlBounds)
  useEffect(() => {
    if (active) return
    void window.yan.remote.controlBounds(null).catch(() => undefined)
  }, [active])
  useEffect(() => () => void window.yan.remote.controlBounds(null).catch(() => undefined), [])

  return (
    <div ref={viewportRef} className="relative h-full w-full" data-testid="remote-control-pane">
      {error ? (
        <EmptyState className="rp-empty" title={t('devices.controlOpenFailed')} description={error} />
      ) : (
        <div className="flex h-full items-center justify-center">
          <Spinner />
        </div>
      )}
    </div>
  )
}
