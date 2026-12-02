import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react'
import { Maximize2 } from '../../ui/icons'
import { Badge } from '../../ui'
import { HTML_ARTIFACT_SANDBOX, HTML_PREVIEW_CHANNEL, readProbeReply } from '../../../../shared/html-artifact-preview'

const VIEW_WIDTH = 1280
const VIEW_HEIGHT = 800
const DEFAULT_MAX_HEIGHT = 360
const MIN_HEIGHT = 100
const REMEMBERED_LIMIT = 200
const rememberedDocHeights = new Map<string, number>()
const rememberedThumbHeights = new Map<string, number>()

function remember(map: Map<string, number>, key: string, value: number): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > REMEMBERED_LIMIT) map.delete(map.keys().next().value as string)
}

export function rememberedThumbHeight(key: string): number | undefined {
  return rememberedThumbHeights.get(key)
}

export function HtmlArtifactThumb({ url, title, openLabel, onOpen, cacheKey, maxHeight = DEFAULT_MAX_HEIGHT }: { url: string; title: string; openLabel: string; onOpen: () => void; cacheKey?: string; maxHeight?: number }): ReactElement {
  const boxRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [docHeight, setDocHeight] = useState(() => cacheKey ? rememberedDocHeights.get(cacheKey) ?? 0 : 0)
  const shownUrlRef = useRef(url)

  useEffect(() => {
    if (shownUrlRef.current === url) return
    shownUrlRef.current = url
    if (!cacheKey) setDocHeight(0)
  }, [url, cacheKey])

  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      if (!frameRef.current || event.source !== frameRef.current.contentWindow) return
      const reply = readProbeReply(event.data)
      if (!reply || reply.docHeight <= 0) return
      if (cacheKey) remember(rememberedDocHeights, cacheKey, reply.docHeight)
      setDocHeight(reply.docHeight)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [cacheKey])

  useLayoutEffect(() => {
    const box = boxRef.current
    if (!box) return undefined
    const observer = new ResizeObserver(() => setWidth(box.clientWidth))
    observer.observe(box)
    setWidth(box.clientWidth)
    return () => observer.disconnect()
  }, [])

  const scale = width > 0 ? width / VIEW_WIDTH : 0
  const contentHeight = docHeight > 0 ? Math.round(docHeight * scale) : 0
  const naturalHeight = contentHeight || Math.round(VIEW_HEIGHT * scale)
  const height = scale ? Math.min(maxHeight, Math.max(MIN_HEIGHT, naturalHeight)) : 0
  const clipped = scale > 0 && naturalHeight > maxHeight + 4

  useEffect(() => {
    if (cacheKey && height > 0) remember(rememberedThumbHeights, cacheKey, height)
  }, [cacheKey, height])

  const askHeight = (frame: HTMLIFrameElement): void => {
    frame.contentWindow?.postMessage({ [HTML_PREVIEW_CHANNEL]: 'chrome', bare: true }, '*')
    frame.contentWindow?.postMessage({ [HTML_PREVIEW_CHANNEL]: 'probe', id: 1, follow: false }, '*')
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    onOpen()
  }

  return (
    <div
      ref={boxRef}
      className="v3-artifact-thumb"
      role="button"
      tabIndex={0}
      aria-label={`${openLabel} · ${title}`}
      title={openLabel}
      data-testid="v3-artifact-thumb"
      data-clipped={clipped ? '1' : undefined}
      style={{ height: height || undefined }}
      onClick={onOpen}
      onKeyDown={onKeyDown}
    >
      {scale ? (
        <iframe
          ref={frameRef}
          src={url}
          title={title}
          tabIndex={-1}
          aria-hidden
          sandbox={HTML_ARTIFACT_SANDBOX}
          referrerPolicy="no-referrer"
          style={{ width: VIEW_WIDTH, height: VIEW_HEIGHT, transform: `scale(${scale})` }}
          onLoad={(event) => askHeight(event.currentTarget)}
        />
      ) : null}
      <span className="v3-artifact-thumb-open">
        <Badge tone="neutral" overlay className="v3-artifact-thumb-badge">
          <Maximize2 size={12} aria-hidden />
          {openLabel}
        </Badge>
      </span>
    </div>
  )
}
