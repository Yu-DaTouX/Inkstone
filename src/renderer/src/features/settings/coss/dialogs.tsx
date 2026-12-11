import '../../../ui-coss/coss.css'
import { useId, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { Button } from '../../../ui-coss/button'
import { Checkbox } from '../../../ui-coss/checkbox'
import { Input } from '../../../ui-coss/input'
import { Textarea } from '../../../ui-coss/textarea'
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogPopup,
  AlertDialogTitle,
  Dialog,
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogDescription,
  DialogPopup,
  DialogTitle
} from '../../../ui-coss/dialog'
import { cn } from '../../../ui-coss/cn'
import { useOptionalT } from '../../../i18n'

// 设置里的对话框（coss ui）：标题 + 一句说明 + 正文，底部取消在左、确认在右。
// 危险操作的确认按钮用红色描边，默认焦点落在取消上；进行中按钮转圈，Esc 和取消都先失效。

const SIZE = { sm: 'max-w-[400px]', md: 'max-w-[520px]' } as const

export function SettingsConfirm({
  isOpen,
  onOpenChange,
  title,
  description,
  children,
  confirmLabel,
  cancelLabel,
  tone = 'default',
  onConfirm,
  onCancel,
  isConfirmDisabled = false,
  isPending: isPendingProp,
  closeOnConfirm = true,
  size = 'sm',
  confirmTestId,
  cancelTestId,
  'data-testid': testId
}: {
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  children?: ReactNode
  confirmLabel?: ReactNode
  cancelLabel?: ReactNode
  tone?: 'default' | 'danger'
  onConfirm: () => void | Promise<unknown>
  onCancel?: () => void
  isConfirmDisabled?: boolean
  isPending?: boolean
  /** 确认后自动关闭；为 false 时由调用方关 */
  closeOnConfirm?: boolean
  size?: keyof typeof SIZE
  confirmTestId?: string
  cancelTestId?: string
  'data-testid'?: string
}): ReactElement {
  const t = useOptionalT()
  const [running, setRunning] = useState(false)
  const pending = isPendingProp ?? running
  const cancelRef = useRef<HTMLButtonElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const confirm = (): void => {
    const result = onConfirm()
    if (result != null && typeof (result as Promise<unknown>).then === 'function') {
      setRunning(true)
      ;(result as Promise<unknown>).then(
        () => {
          setRunning(false)
          if (closeOnConfirm) onOpenChange(false)
        },
        () => setRunning(false)
      )
      return
    }
    if (closeOnConfirm) onOpenChange(false)
  }
  const cancel = (): void => {
    if (pending) return
    onCancel?.()
    onOpenChange(false)
  }
  return (
    <AlertDialog open={isOpen} onOpenChange={(open) => (open ? onOpenChange(true) : cancel())}>
      <AlertDialogPopup className={SIZE[size]} data-testid={testId} initialFocus={tone === 'danger' ? cancelRef : confirmRef}>
        <div className="flex flex-col gap-2 p-6 pb-3">
          <AlertDialogTitle>{title}</AlertDialogTitle>
          {description != null ? <AlertDialogDescription>{description}</AlertDialogDescription> : null}
        </div>
        {children != null ? <DialogBody>{children}</DialogBody> : null}
        <DialogFooter>
          <Button ref={cancelRef} variant="ghost" onClick={cancel} disabled={pending} data-testid={cancelTestId}>
            {cancelLabel ?? t('ui.cancel')}
          </Button>
          <Button
            ref={confirmRef}
            variant={tone === 'danger' ? 'destructive-outline' : 'default'}
            onClick={confirm}
            disabled={isConfirmDisabled}
            loading={pending}
            data-testid={confirmTestId}
          >
            {confirmLabel ?? t('ui.confirm')}
          </Button>
        </DialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  )
}

/** 带表单的对话框：点外面不关，进行中 Esc 也不关；按钮由调用方放进 SettingsDialogFooter */
export function SettingsFormDialog({
  title,
  description,
  busy = false,
  onClose,
  size = 'md',
  testId,
  children
}: {
  title: ReactNode
  description?: ReactNode
  busy?: boolean
  onClose: () => void
  size?: keyof typeof SIZE
  testId?: string
  children: ReactNode
}): ReactElement {
  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogPopup className={SIZE[size]} data-testid={testId}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description != null ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        {children}
      </DialogPopup>
    </Dialog>
  )
}

export { DialogBody as SettingsDialogBody, DialogFooter as SettingsDialogFooter }

/** 复选框 + 文字标签，整行可点 */
export function SettingsCheckbox({
  checked,
  defaultChecked,
  onChange,
  disabled,
  testId,
  className,
  children
}: {
  checked?: boolean
  defaultChecked?: boolean
  onChange?: (checked: boolean) => void
  disabled?: boolean
  testId?: string
  className?: string
  children: ReactNode
}): ReactElement {
  return (
    <label className={cn('inline-flex items-center gap-2 text-sm', disabled ? 'opacity-64' : 'cursor-default', className)} data-coss="">
      <Checkbox
        checked={checked}
        defaultChecked={defaultChecked}
        onCheckedChange={(value) => onChange?.(value)}
        disabled={disabled}
        data-testid={testId}
      />
      <span>{children}</span>
    </label>
  )
}

/** 表单里的一项：标签在上，输入框占满一行，提示在下（一行以内） */
export function SettingsField({
  label,
  hint,
  value,
  onChange,
  disabled,
  multiline = false,
  rows,
  placeholder,
  maxLength,
  required,
  autoFocus,
  name,
  'data-testid': testId
}: {
  label: ReactNode
  hint?: ReactNode
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  multiline?: boolean
  rows?: number
  placeholder?: string
  maxLength?: number
  required?: boolean
  autoFocus?: boolean
  name?: string
  'data-testid'?: string
}): ReactElement {
  const id = useId()
  const hintId = `${id}-hint`
  const common = {
    id,
    name,
    value,
    placeholder,
    maxLength,
    required,
    autoFocus,
    disabled,
    'aria-describedby': hint != null ? hintId : undefined,
    'data-testid': testId
  }
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="font-medium text-sm">
        {label}
      </label>
      {multiline ? (
        <Textarea {...common} rows={rows} style={{ minHeight: rows ? `calc(${rows}lh + 0.75rem)` : undefined, maxHeight: '40vh' }} onChange={(event) => onChange(event.currentTarget.value)} />
      ) : (
        <Input {...common} onValueChange={(next) => onChange(next)} />
      )}
      {hint != null ? (
        <p id={hintId} className="m-0 text-muted-foreground text-xs">
          {hint}
        </p>
      ) : null}
    </div>
  )
}
