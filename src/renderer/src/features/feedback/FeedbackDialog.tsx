import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type ReactElement } from 'react'
import {
  FEEDBACK_ATTACHMENT_MAX_BYTES,
  FEEDBACK_ATTACHMENT_MAX_COUNT,
  FEEDBACK_ATTACHMENTS_MAX_TOTAL_BYTES,
  TELEMETRY_CONTACT_MAX_CHARS,
  TELEMETRY_FEEDBACK_MAX_CHARS,
  type FeedbackLogPreview,
  type TelemetryFeedbackAttachment
} from '../../../../shared/telemetry'
import { BUILD_INFO } from '../../../../shared/build-info'
import { feedbackIssueUrl, feedbackPlainText } from './feedback-fallback'
import { useI18n } from '../../i18n'
import { Notice, showToast } from '../../ui'
import { ChevronDown, FileText, PaperclipIcon, X } from '../../ui/icons'
import { Button } from '../../ui-coss/button'
import { FormDialog, FormDialogBody, FormDialogFooter, FormField, SwitchField } from '../../ui-coss/form-dialogs'
import { feedbackText, type FeedbackText } from './feedback-text'
import { useFeedback } from './feedback-store'
import './feedback-dialog.css'

type Phase = { kind: 'edit'; error?: string; fallback?: boolean } | { kind: 'sending' } | { kind: 'sent' }

interface Picked {
  id: number
  file: File
  preview?: string
}

export function FeedbackDialog(): ReactElement | null {
  const open = useFeedback((s) => s.open)
  return open ? <FeedbackForm /> : null
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function addFiles(current: Picked[], files: File[], nextId: () => number, text: FeedbackText): { list: Picked[]; error?: string } {
  const list = [...current]
  let total = list.reduce((sum, item) => sum + item.file.size, 0)
  for (const file of files) {
    if (list.length >= FEEDBACK_ATTACHMENT_MAX_COUNT) return { list, error: text.attachTooMany.replace('{n}', String(FEEDBACK_ATTACHMENT_MAX_COUNT)) }
    if (file.size === 0) continue
    if (file.size > FEEDBACK_ATTACHMENT_MAX_BYTES) return { list, error: text.attachTooLarge.replace('{name}', file.name).replace('{size}', formatSize(FEEDBACK_ATTACHMENT_MAX_BYTES)) }
    if (total + file.size > FEEDBACK_ATTACHMENTS_MAX_TOTAL_BYTES) return { list, error: text.attachTotalTooLarge.replace('{size}', formatSize(FEEDBACK_ATTACHMENTS_MAX_TOTAL_BYTES)) }
    total += file.size
    list.push({ id: nextId(), file, ...(file.type.startsWith('image/') ? { preview: URL.createObjectURL(file) } : {}) })
  }
  return { list }
}

async function toAttachments(list: Picked[]): Promise<TelemetryFeedbackAttachment[]> {
  return Promise.all(list.map(async ({ file }) => ({
    name: file.name || 'pasted.png',
    type: file.type || 'application/octet-stream',
    data: new Uint8Array(await file.arrayBuffer())
  })))
}

function FeedbackForm(): ReactElement {
  const { lang } = useI18n()
  const text = feedbackText(lang)
  const hide = useFeedback((s) => s.hide)
  const [message, setMessage] = useState('')
  const [contact, setContact] = useState('')
  const [picked, setPicked] = useState<Picked[]>([])
  const [attachError, setAttachError] = useState('')
  const [dragging, setDragging] = useState(false)
  const [phase, setPhase] = useState<Phase>({ kind: 'edit' })
  const [log, setLog] = useState<FeedbackLogPreview | null>(null)
  const [includeLog, setIncludeLog] = useState(true)
  const [showLog, setShowLog] = useState(false)
  const [available, setAvailable] = useState(true)
  const inputRef = useRef<HTMLInputElement>(null)
  const idRef = useRef(0)
  const pickedRef = useRef(picked)
  pickedRef.current = picked
  const busy = phase.kind === 'sending'

  useEffect(() => () => {
    for (const item of pickedRef.current) if (item.preview) URL.revokeObjectURL(item.preview)
  }, [])

  useEffect(() => {
    let alive = true
    void window.yan.telemetry.status().then((status) => { if (alive) setAvailable(status.available) }).catch(() => undefined)
    void window.yan.telemetry.feedbackLog().then((preview) => { if (alive) setLog(preview) }).catch(() => { if (alive) setLog({ text: '', lines: 0 }) })
    return () => { alive = false }
  }, [])

  const attachLog = includeLog && !!log?.text
  const fallback = !available || (phase.kind === 'edit' && phase.fallback === true)
  const plain = (): string => feedbackPlainText({
    message,
    contact,
    env: text.envLine.replace('{version}', BUILD_INFO.version || '—').replace('{platform}', navigator.platform || '—'),
    logHeading: text.logHeading,
    log: attachLog ? log?.text : undefined
  })
  const copyAll = async (): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(plain())
      return true
    } catch {
      showToast(text.copyFailed, { tone: 'danger' })
      return false
    }
  }
  const copy = (): void => {
    void copyAll().then((ok) => { if (ok) showToast(text.copied, { tone: 'success' }) })
  }
  const fileOnGithub = (): void => {
    const url = feedbackIssueUrl(BUILD_INFO.repositoryUrl, message, text.envLine.replace('{version}', BUILD_INFO.version || '—').replace('{platform}', navigator.platform || '—'))
    if (!url) return
    void copyAll().then((ok) => {
      void window.yan.browser.openExternal(url).catch(() => undefined)
      if (ok) showToast(text.githubOpened, { tone: 'success' })
    })
  }

  const add = (files: File[]): void => {
    if (busy || files.length === 0) return
    const result = addFiles(pickedRef.current, files, () => ++idRef.current, text)
    setPicked(result.list)
    setAttachError(result.error ?? '')
  }

  const remove = (id: number): void => {
    const item = picked.find((entry) => entry.id === id)
    if (item?.preview) URL.revokeObjectURL(item.preview)
    setPicked(picked.filter((entry) => entry.id !== id))
    setAttachError('')
  }

  const onPaste = (event: ClipboardEvent<HTMLDivElement>): void => {
    const files = [...event.clipboardData.files]
    if (files.length === 0) return
    event.preventDefault()
    add(files)
  }

  const onDragOver = (event: DragEvent<HTMLDivElement>): void => {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    setDragging(true)
  }

  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    setDragging(false)
    if (event.dataTransfer.files.length === 0) return
    event.preventDefault()
    add([...event.dataTransfer.files])
  }

  const submit = (): void => {
    if (busy || !message.trim()) return
    setPhase({ kind: 'sending' })
    void toAttachments(picked)
      .then((attachments) => window.yan.telemetry.feedback({
        message,
        ...(contact.trim() ? { contact } : {}),
        ...(attachments.length ? { attachments } : {}),
        ...(attachLog && log ? { log: log.text } : {})
      }))
      .then((result) => {
        if (result.ok) setPhase({ kind: 'sent' })
        else if (result.reason === 'unavailable') { setAvailable(false); setPhase({ kind: 'edit' }) }
        else setPhase({ kind: 'edit', error: text[result.reason], fallback: result.reason === 'failed' })
      })
      .catch(() => setPhase({ kind: 'edit', error: text.failed, fallback: true }))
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
        <div
          className="v3-feedback-form"
          data-dragging={dragging ? '1' : undefined}
          onPaste={onPaste}
          onDragOver={onDragOver}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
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
          <div className="v3-feedback-attach">
            {picked.length ? (
              <ul className="v3-feedback-attach__list" data-testid="feedback-attachments">
                {picked.map((item) => (
                  <li key={item.id} className="v3-feedback-attach__item">
                    {item.preview ? (
                      <img className="v3-feedback-attach__thumb" src={item.preview} alt="" />
                    ) : (
                      <span className="v3-feedback-attach__thumb v3-feedback-attach__thumb--file"><FileText aria-hidden /></span>
                    )}
                    <span className="v3-feedback-attach__meta">
                      <span className="v3-feedback-attach__name" title={item.file.name}>{item.file.name || 'pasted.png'}</span>
                      <span className="v3-feedback-attach__size">{formatSize(item.file.size)}</span>
                    </span>
                    <button
                      type="button"
                      className="v3-feedback-attach__remove"
                      aria-label={text.attachRemove}
                      title={text.attachRemove}
                      disabled={busy}
                      onClick={() => remove(item.id)}
                    >
                      <X aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="v3-feedback-attach__bar">
              <Button
                variant="outline"
                size="sm"
                disabled={busy || picked.length >= FEEDBACK_ATTACHMENT_MAX_COUNT}
                onClick={() => inputRef.current?.click()}
                data-testid="feedback-attach"
              >
                <PaperclipIcon aria-hidden />
                {text.attachAdd}
              </Button>
              <span className="v3-feedback-attach__hint">{text.attachHint}</span>
            </div>
            <input
              ref={inputRef}
              type="file"
              multiple
              hidden
              data-testid="feedback-attach-input"
              onChange={(event) => {
                add([...(event.currentTarget.files ?? [])])
                event.currentTarget.value = ''
              }}
            />
            {attachError ? <Notice tone="ask" compact data-testid="feedback-attach-error">{attachError}</Notice> : null}
          </div>
          <div className="v3-feedback-log" data-testid="feedback-log">
            <div className="v3-feedback-log__bar">
              <SwitchField checked={attachLog} disabled={busy || !log?.text} onChange={setIncludeLog} testId="feedback-log-include">
                <span className="v3-feedback-log__label">{text.logLabel}</span>
                <span className="v3-feedback-log__meta">{log === null ? '…' : log.text ? text.logDesc.replace('{n}', String(log.lines)) : text.logEmpty}</span>
              </SwitchField>
              {log?.text ? (
                <Button variant="ghost" size="xs" aria-expanded={showLog} onClick={() => setShowLog(!showLog)} data-testid="feedback-log-view">
                  {showLog ? text.logHide : text.logView}
                  <ChevronDown aria-hidden className="v3-feedback-log__caret" data-open={showLog ? '1' : undefined} />
                </Button>
              ) : null}
            </div>
            {showLog && log?.text ? <pre className="v3-feedback-log__text" tabIndex={0} data-testid="feedback-log-text">{log.text}</pre> : null}
          </div>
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
          {!available ? <Notice tone="ask" compact data-testid="feedback-fallback">{text.fallback}</Notice> : null}
        </div>
      </FormDialogBody>
      <FormDialogFooter>
        <Button variant="ghost" onClick={hide} disabled={busy}>{text.cancel}</Button>
        {fallback ? (
          <>
            <Button variant="outline" disabled={!message.trim()} onClick={copy} data-testid="feedback-copy">{text.copy}</Button>
            {BUILD_INFO.repositoryUrl ? <Button disabled={!message.trim()} onClick={fileOnGithub} data-testid="feedback-github">{text.github}</Button> : null}
          </>
        ) : null}
        {available ? <Button variant={fallback ? 'outline' : 'default'} loading={busy} disabled={!message.trim()} onClick={submit} data-testid="feedback-send">{text.send}</Button> : null}
      </FormDialogFooter>
    </FormDialog>
  )
}
