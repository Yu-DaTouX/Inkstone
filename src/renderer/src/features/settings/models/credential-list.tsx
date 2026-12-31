import type { ReactElement, ReactNode } from 'react'
import { Pencil, Trash2 } from '../../../ui/icons'
import { Badge, Button, cancelOnEscape, Input } from '../coss/kit'

// 已保存的账号和 Key：一行一个，当前项有标记；改备注和移除是图标按钮，移除要再点一次确认

export function CredentialList({ label, testId, children }: { label: string; testId?: string; children: ReactNode }): ReactElement {
  return (
    <ul className="m-0 flex list-none flex-col divide-y divide-border rounded-lg border border-border p-0" aria-label={label} data-testid={testId}>
      {children}
    </ul>
  )
}

export function CredentialRow({ active, testId, children }: { active: boolean; testId?: string; children: ReactNode }): ReactElement {
  return (
    <li className="flex min-h-10 items-center gap-2 px-3 py-1.5" data-active={active ? '1' : '0'} data-testid={testId}>
      {children}
    </li>
  )
}

export function CredentialRowActions({
  active,
  use,
  currentLabel,
  renameLabel,
  removeLabel,
  confirmLabel,
  confirming,
  disabled,
  removeTestId,
  confirmTestId,
  onRename,
  onRemove,
  onConfirm
}: {
  active: boolean
  use: ReactNode
  currentLabel: string
  renameLabel?: string
  removeLabel: string
  confirmLabel: string
  confirming: boolean
  disabled?: boolean
  removeTestId?: string
  confirmTestId?: string
  onRename(): void
  onRemove(): void
  onConfirm(): void
}): ReactElement {
  return (
    <span className="ms-auto flex shrink-0 items-center gap-1">
      {active ? <Badge variant="success" size="sm">{currentLabel}</Badge> : use}
      {renameLabel ? (
        <Button variant="ghost" size="icon-sm" disabled={disabled} aria-label={renameLabel} title={renameLabel} onClick={onRename}>
          <Pencil className="size-3.5" aria-hidden="true" />
        </Button>
      ) : null}
      {confirming ? (
        <Button variant="destructive-outline" size="sm" disabled={disabled} data-testid={confirmTestId} onClick={onConfirm}>
          {confirmLabel}
        </Button>
      ) : (
        <Button variant="ghost" size="icon-sm" disabled={disabled} aria-label={removeLabel} title={removeLabel} data-testid={removeTestId} onClick={onRemove}>
          <Trash2 className="size-3.5" aria-hidden="true" />
        </Button>
      )}
    </span>
  )
}

export function CredentialRename({
  label,
  value,
  disabled,
  saveLabel,
  cancelLabel,
  onChange,
  onSave,
  onCancel
}: {
  label: string
  value: string
  disabled?: boolean
  saveLabel: string
  cancelLabel: string
  onChange(value: string): void
  onSave(): void
  onCancel(): void
}): ReactElement {
  return (
    <form
      className="flex w-full items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (value.trim()) onSave()
      }}
      onKeyDown={(event) => cancelOnEscape(event, () => { if (!disabled) onCancel() })}
    >
      <Input className="flex-1" aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} maxLength={40} disabled={disabled} autoFocus />
      <Button type="submit" size="sm" disabled={disabled || !value.trim()}>
        {saveLabel}
      </Button>
      <Button variant="ghost" size="sm" disabled={disabled} onClick={onCancel}>
        {cancelLabel}
      </Button>
    </form>
  )
}
