import { useEffect, useState, type JSX } from 'react'
import {
  UNSTABLE_Toast as RACToast,
  UNSTABLE_ToastContent as RACToastContent,
  UNSTABLE_ToastQueue,
  UNSTABLE_ToastRegion as RACToastRegion,
  composeRenderProps
} from 'react-aria-components'
import { CircleAlert, CircleCheck, Info, TriangleAlert } from './icons'
import { useOptionalT } from '../i18n'
import { cx } from './cx'
import { Button } from './Button'
import { Dialog, DialogFooter, Modal, ModalOverlay } from './Dialog'
import { motionAllowed, motionMs } from './motion-hooks'
import { CloseButton } from './IconButton'

export type ToastTone = 'info' | 'success' | 'warning' | 'danger'

export interface ToastContent {
  title: string
  description?: string
  tone?: ToastTone
  action?: { label: string; onAction: () => void }
  detail?: { label: string; onOpen: () => void }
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

export function ToastRegion({ className }: { className?: string } = {}) {
  const t = useOptionalT()
  const [details, setDetails] = useState<ToastDetails | null>(null)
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
        data-workspace-ui=""
        aria-label={t('ui.toastRegion')}
        className={composeRenderProps(className, (cn) => cx('ui-toast-region', cn))}
      >
        {({ toast }) => {
          const long = toast.content.title.length > DETAIL_TITLE_MAX || (toast.content.description?.length ?? 0) > DETAIL_DESC_MAX
          const problem = toast.content.tone === 'danger' || toast.content.tone === 'warning'
          const detail = toast.content.detail ?? (problem && long ? {
            label: t('ui.toastDetails'),
            onOpen: () => showToastDetails({
              title: t('ui.toastDetailsTitle'),
              text: [toast.content.title, toast.content.description].filter(Boolean).join('\n\n')
            })
          } : undefined)
          return (
            <RACToast toast={toast} data-toast-key={toast.key} className={cx('ui-toast', `ui-toast--${toast.content.tone ?? 'info'}`)}>
              <RACToastContent className="ui-toast__content">
                <span className="ui-toast__icon" aria-hidden="true">
                  {toneIcon(toast.content.tone)}
                </span>
                <span className="ui-toast__text">
                  <span className="ui-toast__title" title={toast.content.title}>{toast.content.title}</span>
                  {toast.content.description ? (
                    <span className="ui-toast__desc">{toast.content.description}</span>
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
              {toast.content.action ? (
                <Button
                  size="sm"
                  variant="secondary"
                  className="ui-toast__action"
                  onPress={() => {
                    toast.content.action?.onAction()
                    toastQueue.close(toast.key)
                  }}
                >
                  {toast.content.action.label}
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
        }}
      </RACToastRegion>
      {details ? <ToastDetailsDialog details={details} onClose={() => setDetails(null)} /> : null}
    </>
  )
}
