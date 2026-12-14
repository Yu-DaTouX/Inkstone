import { useState, type ReactElement } from 'react'
import { TELEMETRY_CONTACT_MAX_CHARS, TELEMETRY_FEEDBACK_MAX_CHARS } from '../../../../shared/telemetry'
import { useI18n } from '../../i18n'
import { Notice } from '../../ui'
import { Button } from '../../ui-coss/button'
import { FormDialog, FormDialogBody, FormDialogFooter, FormField } from '../../ui-coss/form-dialogs'
import { feedbackText } from './feedback-text'
import { useFeedback } from './feedback-store'

type Phase = { kind: 'edit'; error?: string } | { kind: 'sending' } | { kind: 'sent' }

export function FeedbackDialog(): ReactElement | null {
  const open = useFeedback((s) => s.open)
  return open ? <FeedbackForm /> : null
}

function FeedbackForm(): ReactElement {
  const { lang } = useI18n()
  const text = feedbackText(lang)
  const hide = useFeedback((s) => s.hide)
  const [message, setMessage] = useState('')
  const [contact, setContact] = useState('')
  const [phase, setPhase] = useState<Phase>({ kind: 'edit' })
  const busy = phase.kind === 'sending'

  const submit = (): void => {
    if (busy || !message.trim()) return
    setPhase({ kind: 'sending' })
    void window.yan.telemetry
      .feedback({ message, ...(contact.trim() ? { contact } : {}) })
      .then((result) => {
        if (result.ok) setPhase({ kind: 'sent' })
        else setPhase({ kind: 'edit', error: text[result.reason] })
      })
      .catch(() => setPhase({ kind: 'edit', error: text.failed }))
  }

  if (phase.kind === 'sent') {
    return (
      <FormDialog title={text.title} onClose={hide} dismissible testId="feedback-dialog">
        <FormDialogBody>
          <Notice tone="ok" compact data-testid="feedback-sent">{text.sent}</Notice>
        </FormDialogBody>
        <FormDialogFooter>
          <Button onClick={hide} data-testid="feedback-done">{text.done}</Button>
        </FormDialogFooter>
      </FormDialog>
    )
  }

  return (
    <FormDialog title={text.title} description={text.description} busy={busy} onClose={hide} testId="feedback-dialog">
      <FormDialogBody>
        <FormField
          label={text.message}
          placeholder={text.messagePlaceholder}
          value={message}
          onChange={setMessage}
          multiline
          rows={6}
          maxLength={TELEMETRY_FEEDBACK_MAX_CHARS}
          required
          autoFocus
          disabled={busy}
          data-testid="feedback-message"
        />
        <FormField
          label={text.contact}
          placeholder={text.contactPlaceholder}
          value={contact}
          onChange={setContact}
          maxLength={TELEMETRY_CONTACT_MAX_CHARS}
          disabled={busy}
          onEnter={submit}
          data-testid="feedback-contact"
        />
        {phase.kind === 'edit' && phase.error ? <Notice tone="fail" compact data-testid="feedback-error">{phase.error}</Notice> : null}
      </FormDialogBody>
      <FormDialogFooter>
        <Button variant="ghost" onClick={hide} disabled={busy}>{text.cancel}</Button>
        <Button loading={busy} disabled={!message.trim()} onClick={submit} data-testid="feedback-send">{text.send}</Button>
      </FormDialogFooter>
    </FormDialog>
  )
}
