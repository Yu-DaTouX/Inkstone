import { useRef, useState, type ReactElement } from 'react'
import { badgeColors, badgeStyle, badgeText, type CodexBadge } from '../../../../../shared/codex-badge'
import { codexNumber } from '../../../../../shared/codex-provider'
import { useT } from '../../../i18n'
import { Check } from '../../../ui/icons'
import { Popover, PopoverPopup, PopoverTrigger } from '../../../ui-coss/popover'
import { Button, Input } from '../coss/kit'
import { useModelsText } from './models-text'

interface Props {
  instance: string
  badge?: CodexBadge
  disabled: boolean
  onSave: (instance: string, badge: CodexBadge) => Promise<void>
}

export function AccountBadgeEditor({ instance, badge, disabled, onSave }: Props): ReactElement {
  const t = useT()
  const text = useModelsText()
  const number = String(codexNumber(instance))
  const label = `${text('editBadge')} · ChatGPT ${number}`
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [draft, setDraft] = useState('')
  const [color, setColor] = useState<CodexBadge['color']>('default')
  const input = useRef<HTMLInputElement>(null)
  const composing = useRef(false)
  const save = async (): Promise<void> => {
    if (disabled || saving || composing.current) return
    setSaving(true)
    try {
      await onSave(instance, { text: badgeText(draft), color })
      setOpen(false)
    } catch {
      // patchSettings reports the error; leave the draft open for retry.
    } finally {
      setSaving(false)
    }
  }
  return (
    <Popover open={open} onOpenChange={(next) => {
      if (next) {
        composing.current = false
        setDraft(badge?.text ?? '')
        setColor(badge?.color ?? 'default')
      }
      setOpen(next)
    }}>
      <PopoverTrigger disabled={disabled || saving} aria-label={label} title={label} data-testid="ms-codex-badge"
        className="inline-flex h-6 min-w-6 shrink-0 items-center justify-center whitespace-nowrap rounded-full px-1.5 text-xs font-semibold focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        style={badgeStyle(badge?.color)}>{badge?.text || number}</PopoverTrigger>
      <PopoverPopup align="start" aria-label={label} initialFocus={input} testId="ms-codex-badge-editor">
        <form className="flex w-48 flex-col gap-3" onSubmit={event => { event.preventDefault(); void save() }}>
          <Input ref={input} aria-label={text('badgeText')} value={draft} placeholder={number} disabled={saving}
            onCompositionStart={() => { composing.current = true }}
            onCompositionEnd={event => { composing.current = false; setDraft(badgeText(event.currentTarget.value)) }}
            onChange={event => setDraft(composing.current ? event.target.value : badgeText(event.target.value))} />
          <div className="flex justify-between" role="group" aria-label={text('badgeColor')}>
            {badgeColors.map(value => (
              <Button key={value} type="button" size="icon-sm" variant="ghost" className="rounded-full" disabled={saving}
                aria-label={text(`badge_${value}`)} aria-pressed={color === value} style={badgeStyle(value)} onClick={() => setColor(value)}>
                {color === value && <Check className="size-4" aria-hidden="true" />}
              </Button>
            ))}
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>{t('ui.cancel')}</Button>
            <Button type="submit" size="sm" disabled={disabled || saving}>{t('auth.save')}</Button>
          </div>
        </form>
      </PopoverPopup>
    </Popover>
  )
}
