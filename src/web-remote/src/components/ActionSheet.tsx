import { useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { ArrowLeft, X } from '@icons'
import { popAt } from '../api/pop-at'
import { useOverlayBack } from '../useOverlayBack'

export interface SheetAction {
  key: string
  label: string
  detail?: string
  icon: ReactNode
  danger?: boolean
  disabled?: boolean
  /** 和上一项之间空开一段 */
  line?: boolean
  onPress: () => void
}

/** 和 styles.css 里 .rw-picker 改成底部弹出的那条媒体查询互补 */
const ROOMY_MQ = '(min-width: 601px)'

/** 手机上从底部弹出；宽屏给了 at 就贴着那个按钮弹出，没给就居中。返回键和点空白处都关它 */
export function Sheet({ title, onClose, onBack, className, head, at, children }: { title: string; onClose: () => void; onBack?: () => void; className?: string; head?: ReactNode; at?: Element | null; children: ReactNode }): ReactElement {
  const dialog = useRef<HTMLDialogElement>(null)
  const [pop] = useState(() => !!at && window.matchMedia(ROOMY_MQ).matches)
  useOverlayBack([{ open: !!onBack, close: onBack ?? onClose }, { open: true, close: onClose }])
  // 先打开再摆位置，同一帧里做完，不会在左上角闪一下
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    // showModal 会把焦点放到第一个按钮（关闭），有输入框时改放输入框
    el.querySelector('input')?.focus()
    if (!pop || !at) return () => el.close()
    const place = (): void => {
      // 按钮不在了（列表刷新、切了布局）就留在原处
      if (!at.isConnected) return
      const { left, top } = popAt(at.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }, { width: el.offsetWidth, height: el.offsetHeight })
      const from = at.getBoundingClientRect()
      el.style.transformOrigin = `${from.left + from.width / 2 - left}px ${top > from.top ? 0 : el.offsetHeight}px`
      el.style.left = `${left}px`
      el.style.top = `${top}px`
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(el)
    window.addEventListener('resize', place)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      el.close()
    }
  }, [pop, at])
  return (
    <dialog ref={dialog} className={['rw-picker', pop && 'rw-pop', className].filter(Boolean).join(' ')} aria-label={title}
      onCancel={(event) => { event.preventDefault(); (onBack ?? onClose)() }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="rw-picker-body">
        {onBack ? (
          <header className="rw-sheet-back"><button type="button" aria-label="返回" onClick={onBack}><ArrowLeft size={18} /></button><strong className="rw-sheet-title">{title}</strong></header>
        ) : pop ? null : head ?? <header><strong className="rw-sheet-title">{title}</strong><button type="button" aria-label="关闭" onClick={onClose}><X size={18} /></button></header>}
        {children}
      </div>
    </dialog>
  )
}

export function ActionSheet({ title, actions, at, onClose }: { title: string; actions: readonly SheetAction[]; at?: Element | null; onClose: () => void }): ReactElement {
  return (
    <Sheet title={title} at={at} onClose={onClose}>
      <div className="rw-picker-list rw-sheet-actions" data-testid="remote-action-sheet">
        {actions.map((action) => (
          <button key={action.key} type="button" data-line={action.line || undefined} data-danger={action.danger || undefined} disabled={action.disabled}
            onClick={() => { onClose(); action.onPress() }}>
            {action.icon}
            <span>{action.label}{action.detail ? <small>{action.detail}</small> : null}</span>
          </button>
        ))}
      </div>
    </Sheet>
  )
}

export function ConfirmSheet({ title, text, action, danger = true, onConfirm, onClose }: { title: string; text: string; action: string; danger?: boolean; onConfirm: () => void; onClose: () => void }): ReactElement {
  return (
    <Sheet title={title} onClose={onClose}>
      <p className="rw-confirm-text">{text}</p>
      <div className="rw-confirm">
        <button type="button" className="v3w-btn" onClick={onClose}>取消</button>
        <button type="button" className={`v3w-btn ${danger ? 'danger' : 'primary'}`} onClick={() => { onClose(); onConfirm() }} data-testid="remote-confirm">{action}</button>
      </div>
    </Sheet>
  )
}

export function RenameSheet({ value, onSave, onClose }: { value: string; onSave: (name: string) => Promise<void>; onClose: () => void }): ReactElement {
  const [name, setName] = useState(value)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const trimmed = name.trim()
  const save = async (): Promise<void> => {
    if (!trimmed || busy) return
    if (trimmed === value) return onClose()
    setBusy(true)
    setError('')
    try {
      await onSave(trimmed)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setBusy(false)
    }
  }
  return (
    <Sheet title="重命名会话" onClose={onClose}>
      <form className="rw-rename" onSubmit={(event) => { event.preventDefault(); void save() }}>
        <input aria-label="会话名称" value={name} maxLength={200} enterKeyHint="done"
          onFocus={(event) => event.currentTarget.select()} onChange={(event) => setName(event.target.value)} data-testid="remote-rename-input" />
        {error ? <div className="v3w-msg-error" role="alert">{error}</div> : null}
        <button type="submit" className="v3w-btn primary" disabled={!trimmed || busy}>{busy ? '正在保存…' : '保存'}</button>
      </form>
    </Sheet>
  )
}
