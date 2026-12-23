import './coss.css'
import { useId, useRef, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react'
import { Button } from './button'
import { Radio } from '@base-ui/react/radio'
import { RadioGroup } from '@base-ui/react/radio-group'
import { Checkbox } from './checkbox'
import { SegmentedControl, SegmentedControlItem } from './segmented-control'
import { Switch } from './switch'
import { Input } from './input'
import { Textarea } from './textarea'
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
  DialogTitle,
  dialogScrimClassName
} from './dialog'
import { cn } from './cn'
import { useOptionalT } from '../i18n'
import { X } from '../ui/icons'

// 砚自己的组合（不在 coss 原版里）：确认框、表单对话框和表单里的一项，设置页和主界面共用。
// 标题 + 一句说明 + 正文，底部取消在左、确认在右。危险操作的确认按钮用红色描边，默认焦点落在取消上；
// 进行中按钮转圈，Esc 和取消都先失效。scrim=false 时遮罩透明（设置窗口自己会变模糊），否则压暗并轻微模糊。

const SIZE = { sm: 'max-w-[400px]', md: 'max-w-[520px]', lg: 'max-w-[720px]' } as const
const SCRIM = dialogScrimClassName

export function ConfirmDialog({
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
  onDismiss,
  onCloseComplete,
  isConfirmDisabled = false,
  isPending: isPendingProp,
  closeOnConfirm = true,
  size = 'sm',
  scrim = true,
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
  /** 仅 Esc / 点遮罩关闭时调用（点取消按钮不调用） */
  onDismiss?: () => void
  /** 关闭动画播完（底座已归还焦点）后调用，用来交接焦点 */
  onCloseComplete?: () => void
  isConfirmDisabled?: boolean
  isPending?: boolean
  /** 确认后自动关闭；为 false 时由调用方关 */
  closeOnConfirm?: boolean
  size?: keyof typeof SIZE
  scrim?: boolean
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
  const cancel = (dismissed = false): void => {
    if (pending) return
    if (dismissed) onDismiss?.()
    onCancel?.()
    onOpenChange(false)
  }
  return (
    <AlertDialog open={isOpen} onOpenChange={(open) => (open ? onOpenChange(true) : cancel(true))} onOpenChangeComplete={(open) => { if (!open) onCloseComplete?.() }}>
      <AlertDialogPopup className={SIZE[size]} backdropClassName={scrim ? SCRIM : undefined} data-testid={testId} initialFocus={tone === 'danger' ? cancelRef : confirmRef}>
        <div className="flex flex-col gap-2 p-6 pb-3">
          <AlertDialogTitle>{title}</AlertDialogTitle>
          {description != null ? <AlertDialogDescription>{description}</AlertDialogDescription> : null}
        </div>
        {children != null ? <DialogBody>{children}</DialogBody> : null}
        <DialogFooter>
          <Button ref={cancelRef} variant="ghost" onClick={() => cancel()} disabled={pending} data-testid={cancelTestId}>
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

/** 带表单或几个选项的对话框：默认点外面不关（dismissible 时可关），进行中 Esc 也不关；按钮由调用方放进 FormDialogFooter */
export function FormDialog({
  title,
  description,
  busy = false,
  onClose,
  size = 'md',
  scrim = true,
  dismissible = false,
  className,
  closeLabel,
  testId,
  focusPopup = false,
  children
}: {
  title: ReactNode
  description?: ReactNode
  /** 给了就在右上角放一个关闭图标（没有底部按钮的对话框用） */
  closeLabel?: string
  busy?: boolean
  onClose: () => void
  size?: keyof typeof SIZE
  scrim?: boolean
  /** 点遮罩也能关（没有要填的内容时用） */
  dismissible?: boolean
  className?: string
  testId?: string
  /** 打开时焦点落在对话框本身，不落在第一个按钮上（只给人看的对话框用） */
  focusPopup?: boolean
  children: ReactNode
}): ReactElement {
  const popupRef = useRef<HTMLDivElement>(null)
  return (
    <Dialog
      open
      disablePointerDismissal={!dismissible || busy}
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogPopup
        ref={popupRef}
        initialFocus={focusPopup ? popupRef : undefined}
        className={cn(SIZE[size], className)}
        backdropClassName={scrim ? SCRIM : undefined}
        data-testid={testId}
      >
        <DialogHeader className={closeLabel ? 'pe-12' : undefined}>
          <DialogTitle>{title}</DialogTitle>
          {description != null ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        {closeLabel ? (
          <Button variant="ghost" size="icon-sm" className="absolute end-3 top-3" aria-label={closeLabel} title={closeLabel} disabled={busy} onClick={() => onClose()}>
            <X aria-hidden />
          </Button>
        ) : null}
        {children}
      </DialogPopup>
    </Dialog>
  )
}

export { DialogBody as FormDialogBody }

/** 对话框底部按钮行；align="between" 时第一个按钮靠左（如“停止共享”），其余靠右 */
export function FormDialogFooter({ align = 'end', className, ...props }: ComponentProps<typeof DialogFooter> & { align?: 'end' | 'between' }): ReactElement {
  return <DialogFooter className={cn(align === 'between' && '*:first:me-auto', className)} {...props} />
}

/** 复选框 + 文字标签，整行可点 */
export function CheckboxField({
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

/** 开关 + 文字标签，整行可点 */
export function SwitchField({
  checked,
  onChange,
  disabled,
  testId,
  children
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  testId?: string
  children: ReactNode
}): ReactElement {
  return (
    <label className={cn('inline-flex items-center gap-2 text-sm', disabled ? 'opacity-64' : 'cursor-default')} data-coss="">
      <Switch checked={checked} onCheckedChange={(value) => onChange(value)} disabled={disabled} data-testid={testId} />
      <span>{children}</span>
    </label>
  )
}

/** 2–3 个短选项的单选分段控件；fill 时占满一行、各段等宽 */
export function SegmentedChoice<T extends string>({
  label,
  value,
  options,
  disabled,
  fill = false,
  onChange
}: {
  label: string
  value: T
  options: readonly { value: T; label: ReactNode; testId?: string }[]
  disabled?: boolean
  fill?: boolean
  onChange: (value: T) => void
}): ReactElement {
  return (
    <SegmentedControl
      aria-label={label}
      className={fill ? 'w-full' : undefined}
      size="sm"
      render={<RadioGroup value={value} disabled={disabled} onValueChange={(next) => onChange(next as T)} />}
    >
      {options.map((option) => (
        <SegmentedControlItem key={option.value} className={fill ? 'grow' : undefined} render={<Radio.Root value={option.value} data-testid={option.testId} />}>
          {option.label}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  )
}

/** 表单里的一项：标签在上，输入框占满一行，提示在下（一行以内） */
export function FormField({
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
  readOnly,
  mono,
  addon,
  onEnter,
  name,
  error,
  className,
  'data-testid': testId
}: {
  label: ReactNode
  hint?: ReactNode
  /** 非空时输入框标红，并用这句代替提示 */
  error?: ReactNode
  className?: string
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  multiline?: boolean
  rows?: number
  placeholder?: string
  maxLength?: number
  required?: boolean
  autoFocus?: boolean
  readOnly?: boolean
  /** 路径、命令等用等宽字体 */
  mono?: boolean
  /** 输入框右侧的一个小按钮（如“浏览”） */
  addon?: ReactNode
  /** 单行输入时按回车（输入法组字中不算） */
  onEnter?: () => void
  name?: string
  'data-testid'?: string
}): ReactElement {
  const id = useId()
  const hintId = `${id}-hint`
  const note = error != null && error !== false ? error : hint
  const common = {
    id,
    name,
    value,
    placeholder,
    maxLength,
    required,
    autoFocus,
    disabled,
    readOnly,
    className: mono ? 'font-mono' : undefined,
    'aria-describedby': note != null ? hintId : undefined,
    'aria-invalid': error != null && error !== false ? true : undefined,
    'data-testid': testId
  }
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <label htmlFor={id} className="font-medium text-sm">
        {label}
      </label>
      {multiline ? (
        <Textarea {...common} rows={rows} style={{ minHeight: rows ? `calc(${rows}lh + 0.75rem)` : undefined, maxHeight: '40vh' }} onChange={(event) => onChange(event.currentTarget.value)} />
      ) : (
        <div className="flex items-center gap-2">
          <Input
            {...common}
            onValueChange={(next) => onChange(next)}
            onKeyDown={(event) => {
              if (onEnter && event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                onEnter()
              }
            }}
          />
          {addon}
        </div>
      )}
      {note != null ? (
        <p id={hintId} className={cn('m-0 text-xs', note === hint ? 'text-muted-foreground' : 'text-destructive-foreground')}>
          {note}
        </p>
      ) : null}
    </div>
  )
}

/** 对话框正文里的一段次要文字（和说明同色同号）；mono 用于路径、网址、命令 */
export function FormDialogText({ className, mono, ...props }: ComponentProps<'p'> & { mono?: boolean }): ReactElement {
  return <p className={cn('m-0 min-w-0 text-muted-foreground text-sm text-balance [overflow-wrap:anywhere]', mono && 'font-mono text-xs', className)} {...props} />
}
