import { useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react'
import { Toast as ToastPrimitive } from '@base-ui/react/toast'
import { CircleAlert, CircleCheck, Info, TriangleAlert } from './icons'
import { useOptionalT } from '../i18n'
import { cx } from './cx'
import { Button } from './Button'
import { FormDialog, FormDialogBody, FormDialogFooter } from '../ui-coss/form-dialogs'
import { Button as CossButton } from '../ui-coss/button'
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
  // 只是看全文：点外面、Esc、右上角和底部的关闭都能关
  return (
    <FormDialog title={details.title} size="sm" dismissible focusPopup closeLabel={t('ui.close')} onClose={onClose} testId="toast-details">
      <FormDialogBody>
        <div className="ui-toast-detail__text">{details.text}</div>
      </FormDialogBody>
      <FormDialogFooter>
        <CossButton
          size="sm"
          variant="ghost"
          onClick={() => {
            void navigator.clipboard.writeText(details.text).then(
              () => setCopied(true),
              () => undefined
            )
          }}
        >
          {copied ? t('ui.toastCopied') : t('ui.toastCopy')}
        </CossButton>
        <CossButton size="sm" onClick={onClose}>
          {t('ui.close')}
        </CossButton>
      </FormDialogFooter>
    </FormDialog>
  )
}

/* 提示的数据交给 coss（Base UI Toast）的管理器；外面照旧用 toastQueue 的 add / close / subscribe / visibleToasts。
   管理器只把消息发给已经挂上的 ToastRegion，所以还没挂上时先存着，挂上后补发。 */
const MAX_VISIBLE_TOASTS = 3
const manager = ToastPrimitive.createToastManager<ToastContent>()

interface ListedToast {
  key: string
  content: ToastContent
}

let listed: ListedToast[] = []
let pending: Parameters<typeof manager.add>[0][] = []
let regionMounted = 0
const queueListeners = new Set<() => void>()

function emitQueue(): void {
  for (const listener of queueListeners) listener()
}

function forget(key: string): void {
  const next = listed.filter((toast) => toast.key !== key)
  if (next.length === listed.length) return
  listed = next
  emitQueue()
}

let toastSeq = 0

export const toastQueue = {
  add(content: ToastContent, options: { timeout?: number; onClose?: () => void } = {}): string {
    const key = `toast-${++toastSeq}`
    const entry = {
      id: key,
      title: content.title,
      data: content,
      // 0 表示不自动消失
      timeout: options.timeout ?? 0,
      onClose: () => {
        forget(key)
        options.onClose?.()
      }
    }
    listed = [{ key, content }, ...listed]
    if (regionMounted > 0) manager.add(entry)
    else pending.push(entry)
    emitQueue()
    return key
  },
  close(key: string): void {
    const waiting = pending.findIndex((entry) => entry.id === key)
    if (waiting >= 0) {
      const [entry] = pending.splice(waiting, 1)
      entry.onClose?.()
      return
    }
    manager.close(key)
  },
  clear(): void {
    for (const toast of listed) toastQueue.close(toast.key)
  },
  subscribe(listener: () => void): () => void {
    queueListeners.add(listener)
    return () => queueListeners.delete(listener)
  },
  /** 新的在前，最多三条可见，和界面上一致 */
  get visibleToasts(): readonly ListedToast[] {
    return listed.slice(0, MAX_VISIBLE_TOASTS)
  }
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


let lastToastTops = new Map<string, number>()

// 新提醒插在最上方时，旧提醒的布局位置瞬间下移；用 FLIP 从旧位置补一段位移过渡。
function playToastShift(): void {
  const nodes = document.querySelectorAll<HTMLElement>('.ui-toast-region .ui-toast[data-toast-key]')
  const next = new Map<string, number>()
  for (const node of nodes) {
    const key = node.dataset.toastKey
    if (key && !node.hasAttribute('data-ending-style') && !node.hasAttribute('data-limited')) next.set(key, node.offsetTop)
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

type ToastObject = ReturnType<typeof ToastPrimitive.useToastManager<ToastContent>>['toasts'][number]

function ToastItem({ toast }: { toast: ToastObject }): JSX.Element {
  const t = useOptionalT()
  const content = toast.data ?? { title: String(toast.title ?? '') }
  const key = toast.id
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
    // 不开滑动关闭（原来也没有），关闭按钮和 Esc 照旧
    <ToastPrimitive.Root
      toast={toast}
      swipeDirection={[]}
      data-toast-key={key}
      data-has-desc={content.description ? '' : undefined}
      className={cx('ui-toast', `ui-toast--${content.tone ?? 'info'}`)}
    >
      <ToastPrimitive.Content className="ui-toast__content">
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
                  toastQueue.close(key)
                }}
              >
                {source.label}
              </button>
            ) : (
              <span className="ui-toast__source" title={source.label}>{source.label}</span>
            )
          ) : null}
          <ToastPrimitive.Title className="ui-toast__title" title={content.title} render={<span ref={titleRef} />}>
            {content.title}
          </ToastPrimitive.Title>
          {content.description ? (
            <ToastPrimitive.Description className="ui-toast__desc" render={<span ref={descRef} />}>
              {content.description}
            </ToastPrimitive.Description>
          ) : null}
        </span>
      </ToastPrimitive.Content>
      {detail ? (
        <Button
          size="sm"
          variant="secondary"
          className="ui-toast__action"
          data-testid="toast-detail"
          onPress={() => {
            detail.onOpen()
            toastQueue.close(key)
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
            toastQueue.close(key)
          }}
        >
          {content.action.label}
        </Button>
      ) : null}
      <CloseButton
        aria-label={t('ui.closeToast')}
        size="md"
        className="ui-toast__close"
        onPress={() => toastQueue.close(key)}
      />
    </ToastPrimitive.Root>
  )
}

function ToastList(): JSX.Element {
  const { toasts } = ToastPrimitive.useToastManager<ToastContent>()
  useLayoutEffect(() => {
    playToastShift()
  }, [toasts])
  return (
    <>
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} />
      ))}
    </>
  )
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
    regionMounted += 1
    const waiting = pending
    pending = []
    for (const entry of waiting) manager.add(entry)
    return () => {
      regionMounted -= 1
    }
  }, [])
  // 窗口失焦、悬停或焦点在提示上时暂停倒计时，由 coss 的提示区负责
  return (
    <>
      <ToastPrimitive.Provider toastManager={manager} limit={MAX_VISIBLE_TOASTS}>
        <ToastPrimitive.Viewport aria-label={t('ui.toastRegion')} className={cx('ui-toast-region', className)}>
          <ToastList />
        </ToastPrimitive.Viewport>
      </ToastPrimitive.Provider>
      {details ? <ToastDetailsDialog details={details} onClose={() => setDetails(null)} /> : null}
    </>
  )
}
