import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type JSX } from 'react'
import {
  UNSTABLE_Toast as RACToast,
  UNSTABLE_ToastContent as RACToastContent,
  UNSTABLE_ToastQueue,
  UNSTABLE_ToastRegion as RACToastRegion,
  composeRenderProps,
  type QueuedToast
} from 'react-aria-components'
import { CircleAlert, CircleCheck, Info, TriangleAlert } from './icons'
import { useOptionalT } from '../i18n'
import { cx } from './cx'
import { Button } from './Button'
import { Dialog, DialogFooter, Modal, ModalOverlay } from './Dialog'
import { motionAllowed, motionMs } from './motion-hooks'
import { CloseButton } from './IconButton'
import { toastShiftDeltas, toastTextClipped } from './toast-layout'

export type ToastTone = 'info' | 'success' | 'warning' | 'danger'

export interface ToastContent {
  title: string
  description?: string
  tone?: ToastTone
  action?: { label: string; onAction: () => void }
  detail?: { label: string; onOpen: () => void }
  source?: ToastSource
}

export interface ToastSource {
  label: string
  onOpen?: () => void
  openLabel?: string
}

const DETAIL_TITLE_MAX = 36
const DETAIL_DESC_MAX = 120

export interface ToastDetails {
  title: string
  text: string
}

let detailsListener: ((details: ToastDetails) => void) | null = null

export function showToastDetails(details: ToastDetails): void {
  detailsListener?.(details)
}

function ToastDetailsDialog({ details, onClose }: { details: ToastDetails; onClose: () => void }): JSX.Element {
  const t = useOptionalT()
  const [copied, setCopied] = useState(false)
  return (
    <ModalOverlay isDismissable isOpen onOpenChange={(open) => { if (!open) onClose() }}>
      <Modal data-dialog-size="sm">
        <Dialog title={details.title} closeLabel={t('ui.close')} data-testid="toast-details">
          <div className="ui-toast-detail__text">{details.text}</div>
          <DialogFooter>
            <Button
              size="sm"
              variant="ghost"
              onPress={() => {
                void navigator.clipboard.writeText(details.text).then(
                  () => setCopied(true),
                  () => undefined
                )
              }}
            >
              {copied ? t('ui.toastCopied') : t('ui.toastCopy')}
            </Button>
            <Button size="sm" variant="primary" onPress={onClose}>{t('ui.close')}</Button>
          </DialogFooter>
        </Dialog>
      </Modal>
    </ModalOverlay>
  )
}

export const toastQueue = new UNSTABLE_ToastQueue<ToastContent>({ maxVisibleToasts: 3 })

const leavingToasts = new Set<string>()
const closeToastNow = toastQueue.close.bind(toastQueue)
toastQueue.close = (key: string): void => {
  if (leavingToasts.has(key)) return
  const element = typeof document === 'undefined' ? null : document.querySelector<HTMLElement>(`.ui-toast[data-toast-key="${key}"]`)
  if (!element || !motionAllowed()) {
    closeToastNow(key)
    return
  }
  leavingToasts.add(key)
  element.setAttribute('data-leaving', '')
  window.setTimeout(() => {
    leavingToasts.delete(key)
    closeToastNow(key)
  }, motionMs('quick'))
}

export const DEFAULT_TOAST_TIMEOUT_MS = 6500

export interface ShowToastOptions extends Omit<ToastContent, 'title'> {
  timeout?: number
  onClose?: () => void
}

export function showToast(title: string, options: ShowToastOptions = {}): string {
  const { timeout = DEFAULT_TOAST_TIMEOUT_MS, onClose, ...content } = options
  const persistent = content.action != null && options.timeout == null
  return toastQueue.add({ title, ...content }, { timeout: persistent ? undefined : timeout, onClose })
}

function toneIcon(tone: ToastTone | undefined) {
  switch (tone) {
    case 'success':
      return <CircleCheck size={16} />
    case 'warning':
      return <TriangleAlert size={16} />
    case 'danger':
      return <CircleAlert size={16} />
    default:
      return <Info size={16} />
  }
}


const subscribeToasts = (listener: () => void): (() => void) => toastQueue.subscribe(listener)
const visibleToasts = (): QueuedToast<ToastContent>[] => toastQueue.visibleToasts
let lastToastTops = new Map<string, number>()

// 新提醒插在最上方时，旧提醒的布局位置瞬间下移；用 FLIP 从旧位置补一段位移过渡。
function playToastShift(): void {
  const nodes = document.querySelectorAll<HTMLElement>('.ui-toast-region .ui-toast[data-toast-key]')
  const next = new Map<string, number>()
  for (const node of nodes) {
    const key = node.dataset.toastKey
    if (key && !node.hasAttribute('data-leaving')) next.set(key, node.offsetTop)
  }
  const deltas = motionAllowed() ? toastShiftDeltas(lastToastTops, next) : new Map<string, number>()
  lastToastTops = next
  if (!deltas.size) return
  const easing = getComputedStyle(document.documentElement).getPropertyValue('--ease-glide').trim() || 'ease-out'
  for (const node of nodes) {
    const delta = deltas.get(node.dataset.toastKey ?? '')
    if (!delta || typeof node.animate !== 'function') continue
    node.animate([{ translate: `0 ${delta}px` }, { translate: '0 0' }], { duration: motionMs('base'), easing })
  }
}

function ToastItem({ toast }: { toast: QueuedToast<ToastContent> }): JSX.Element {
  const t = useOptionalT()
  const { content } = toast
  const titleRef = useRef<HTMLSpanElement>(null)
  const descRef = useRef<HTMLSpanElement>(null)
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    setClipped(toastTextClipped([titleRef.current, descRef.current]))
  }, [content.title, content.description])
  const long = content.title.length > DETAIL_TITLE_MAX || (content.description?.length ?? 0) > DETAIL_DESC_MAX
  const problem = content.tone === 'danger' || content.tone === 'warning'
  const detail = content.detail ?? (clipped || (problem && long) ? {
    label: t('ui.toastDetails'),
    onOpen: () => showToastDetails({
      title: t('ui.toastDetailsTitle'),
      text: [content.source?.label, content.title, content.description].filter(Boolean).join('\n\n')
    })
  } : undefined)
  const source = content.source
  return (
    <RACToast toast={toast} data-toast-key={toast.key} data-has-desc={content.description ? '' : undefined} className={cx('ui-toast', `ui-toast--${content.tone ?? 'info'}`)}>
      <RACToastContent className="ui-toast__content">
        <span className="ui-toast__icon" aria-hidden="true">
          {toneIcon(content.tone)}
        </span>
        <span className="ui-toast__text">
          {source ? (
            source.onOpen ? (
              <button
                type="button"
                className="ui-toast__source"
                data-testid="toast-source"
                title={source.openLabel ?? source.label}
                aria-label={source.openLabel ? `${source.openLabel}: ${source.label}` : source.label}
                onClick={() => {
                  source.onOpen?.()
                  toastQueue.close(toast.key)
                }}
              >
                {source.label}
              </button>
            ) : (
              <span className="ui-toast__source" title={source.label}>{source.label}</span>
            )
          ) : null}
          <span ref={titleRef} className="ui-toast__title" title={content.title}>{content.title}</span>
          {content.description ? (
            <span ref={descRef} className="ui-toast__desc">{content.description}</span>
          ) : null}
        </span>
      </RACToastContent>
      {detail ? (
        <Button
          size="sm"
          variant="secondary"
          className="ui-toast__action"
          data-testid="toast-detail"
          onPress={() => {
            detail.onOpen()
            toastQueue.close(toast.key)
          }}
        >
          {detail.label}
        </Button>
      ) : null}
      {content.action ? (
        <Button
          size="sm"
          variant="secondary"
          className="ui-toast__action"
          onPress={() => {
            content.action?.onAction()
            toastQueue.close(toast.key)
          }}
        >
          {content.action.label}
        </Button>
      ) : null}
      <CloseButton
        aria-label={t('ui.closeToast')}
        size="md"
        className="ui-toast__close"
        onPress={() => toastQueue.close(toast.key)}
      />
    </RACToast>
  )
}

export function ToastRegion({ className }: { className?: string } = {}) {
  const t = useOptionalT()
  const [details, setDetails] = useState<ToastDetails | null>(null)
  const visible = useSyncExternalStore(subscribeToasts, visibleToasts, visibleToasts)
  useLayoutEffect(() => {
    playToastShift()
  }, [visible])
  useEffect(() => {
    detailsListener = setDetails
    return () => {
      detailsListener = null
    }
  }, [])
  useEffect(() => {
    const pause = (): void => toastQueue.pauseAll()
    const resume = (): void => toastQueue.resumeAll()
    window.addEventListener('blur', pause)
    window.addEventListener('focus', resume)
    return () => {
      window.removeEventListener('blur', pause)
      window.removeEventListener('focus', resume)
    }
  }, [])
  return (
    <>
      <RACToastRegion
        queue={toastQueue}
        aria-label={t('ui.toastRegion')}
        className={composeRenderProps(className, (cn) => cx('ui-toast-region', cn))}
      >
        {({ toast }) => <ToastItem toast={toast} />}
      </RACToastRegion>
      {details ? <ToastDetailsDialog details={details} onClose={() => setDetails(null)} /> : null}
    </>
  )
}
