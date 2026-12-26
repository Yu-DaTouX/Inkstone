import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { X } from '@icons'
import { useOverlayBack } from '../useOverlayBack'

export interface SheetAction {
  key: string
  label: string
  detail?: string
  icon: ReactNode
  danger?: boolean
  disabled?: boolean
  onPress: () => void
}

/** 手机上从底部弹出、宽屏居中的对话框；返回键和点空白处都关它 */
export function Sheet({ title, onClose, className, head, children }: { title: string; onClose: () => void; className?: string; head?: ReactNode; children: ReactNode }): ReactElement {
  const dialog = useRef<HTMLDialogElement>(null)
  useOverlayBack([{ open: true, close: onClose }])
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    // showModal 会把焦点放到第一个按钮（关闭），有输入框时改放输入框
    el.querySelector('input')?.focus()
    return () => el.close()
  }, [])
  return (
    <dialog ref={dialog} className={['rw-picker', className].filter(Boolean).join(' ')} aria-label={title}
      onCancel={(event) => { event.preventDefault(); onClose() }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="rw-picker-body">
        {head ?? <header><strong className="rw-sheet-title">{title}</strong><button type="button" aria-label="关闭" onClick={onClose}><X size={18} /></button></header>}
        {children}
      </div>
    </dialog>
  )
}

export function ActionSheet({ title, actions, onClose }: { title: string; actions: readonly SheetAction[]; onClose: () => void }): ReactElement {
  return (
    <Sheet title={title} onClose={onClose}>
      <div className="rw-picker-list rw-sheet-actions" data-testid="remote-action-sheet">
        {actions.map((action) => (
          <button key={action.key} type="button" data-danger={action.danger || undefined} disabled={action.disabled}
            onClick={() => { onClose(); action.onPress() }}>
            {action.icon}
            <span>{action.label}{action.detail ? <small>{action.detail}</small> : null}</span>
          </button>
        ))}
      </div>
    </Sheet>
  )
}

export function ConfirmSheet({ title, text, action, onConfirm, onClose }: { title: string; text: string; action: string; onConfirm: () => void; onClose: () => void }): ReactElement {
  return (
    <Sheet title={title} onClose={onClose}>
      <p className="rw-confirm-text">{text}</p>
      <div className="rw-confirm">
        <button type="button" className="v3w-btn" onClick={onClose}>取消</button>
        <button type="button" className="v3w-btn danger" onClick={() => { onClose(); onConfirm() }} data-testid="remote-confirm">{action}</button>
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
