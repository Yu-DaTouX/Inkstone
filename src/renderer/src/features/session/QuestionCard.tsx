import { useEffect, useId, useMemo, useRef, useState, type JSX } from 'react'
import { useT } from '../../i18n'
import { useStore } from '../../state/store'
import { formatCountdown, UI_TIMEOUT_EXTEND } from '../../../../shared/ui-timeout'
import type { ExtensionUiRequest } from '../../../../shared/ipc'
import type { QuestionField } from '../../../../shared/question-form'
import { Button, IconButton, Kbd, TextArea, TextField } from '../../ui'
import { Card, CardActions, CardChevron, CardControl, CardHead, CardMeta, CardStatus, CardTitle } from '../../ui/Card'
import { Icon } from './Icon'
import { QuestionForm } from './QuestionForm'
import { answersInComposer, composerFormField, focusComposerEditor, releaseComposerQuestion, setComposerQuestion, useComposerFormPicks } from './question-composer'
import { useSessionText } from './text'
import { approvalSlotClaimed, useApprovalSlotVersion, useClaimApprovalSlot } from './approval-slot'
import { claimDigitKeys, digitChoiceIndex, optionClickAnswer, repeatedOptionKey } from './question-keys'
import { cardFocusKeysText, isTypingKey, useTypingDeferredFocus } from './typing-guard'
import { isMacPlatform } from '../../app/shortcuts'
import { useLateQuestions } from './late-question'
import { keyYieldsToModal } from '../../lib/modalLayer'
import './question.css'

const INTERACTIVE = new Set(['select', 'confirm', 'input', 'editor'])

function questionFocusTarget(card: HTMLElement): HTMLElement {
  return card.querySelector<HTMLElement>('.v3-qoption-row, .v3-qoption, input, textarea, select') ?? card
}

// 回答写在主输入框的题：没有选项可点时直接把焦点交给输入框
function composerFocusTarget(card: HTMLElement): HTMLElement {
  return card.querySelector<HTMLElement>('.v3-qoption-row, .v3-qoption') ?? document.querySelector<HTMLElement>('[data-testid="composer-input"]') ?? card
}

// 选项上直接打字：转到输入框接着写（数字键留给选项）
function typeIntoComposer(event: React.KeyboardEvent): void {
  if (event.nativeEvent.isComposing || event.key.length !== 1 || event.key === ' ' || /^[1-9]$/.test(event.key) || event.altKey || !isTypingKey(event)) return
  focusComposerEditor()
}

export function QuestionCard({ requestId }: { requestId?: string } = {}): JSX.Element | null {
  const requests = useStore((s) => s.uiRequests)
  useApprovalSlotVersion()
  useClaimApprovalSlot(requestId && requests.some((r) => r.id === requestId) ? requestId : null)
  const collapsed = useStore((s) => s.uiCollapsed)
  const setCollapsed = useStore((s) => s.setUiCollapsed)
  const [index, setIndex] = useState(0)
  const firstSeen = useRef(new Map<string, number>())

  const list = requestId ? requests.filter((r) => r.id === requestId) : requests.filter((r) => !approvalSlotClaimed(r.id))
  const ids = list.map((r) => r.id).join('|')

  useEffect(() => {
    const alive = new Set(ids ? ids.split('|') : [])
    for (const id of firstSeen.current.keys()) {
      if (!alive.has(id)) firstSeen.current.delete(id)
    }
    setIndex((prev) => Math.min(prev, Math.max(0, alive.size - 1)))
  }, [ids])

  if (!list.length) return null
  const current = Math.min(index, list.length - 1)
  const req = list[current]
  let start = firstSeen.current.get(req.id)
  if (start === undefined) {
    start = Date.now()
    firstSeen.current.set(req.id, start)
  }

  return (
    <PanelBody
      key={req.id}
      req={req}
      fallbackStart={start}
      collapsed={collapsed}
      setCollapsed={setCollapsed}
      page={{ index: current, total: list.length }}
      onPrev={() => setIndex(Math.max(0, current - 1))}
      onNext={() => setIndex(Math.min(list.length - 1, current + 1))}
    />
  )
}

function PanelBody({ req, fallbackStart, collapsed, setCollapsed, page, onPrev, onNext }: {
  req: ExtensionUiRequest
  fallbackStart: number
  collapsed: boolean
  setCollapsed: (v: boolean) => void
  page: { index: number; total: number }
  onPrev: () => void
  onNext: () => void
}): JSX.Element | null {
  const t = useT()
  const tt = useSessionText()
  const reqId = req.id
  const draft = useStore((s) => s.uiDrafts[reqId] ?? '')
  const setUiDraft = useStore((s) => s.setUiDraft)
  const answerUi = useStore((s) => s.answerUi)
  const dismissRequest = useStore((s) => s.dismissRequest)
  const extendUi = useStore((s) => s.extendUi)
  const startUiTimer = useStore((s) => s.startUiTimer)

  const titleId = useId()
  const cardRef = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const answered = useRef(false)
  const composing = useRef(false)
  const [expired, setExpired] = useState(false)
  const [bump, setBump] = useState(0)

  const deadline = req.deadline === undefined ? (req.timeout ? fallbackStart + req.timeout : 0) : req.deadline
  const [remaining, setRemaining] = useState(() => (deadline ? Math.max(0, deadline - Date.now()) : 0))

  useEffect(() => {
    if (req.deadline !== 0) return
    void startUiTimer(reqId)
  }, [reqId, req.deadline, startUiTimer])

  useEffect(() => {
    if (!deadline) return undefined
    const tick = (): void => {
      const left = deadline - Date.now()
      setRemaining(Math.max(0, left))
      if (left <= 0) {
        setExpired(true)
        const state = useStore.getState()
        useLateQuestions.getState().note(req, state.session?.sessionId)
        dismissRequest(reqId)
      }
    }
    tick()
    const id = window.setInterval(tick, 500)
    return () => window.clearInterval(id)
  }, [deadline, reqId, dismissRequest, req])

  const viaComposer = answersInComposer(req)
  const formField = viaComposer ? composerFormField(req) : null
  const deferred = useTypingDeferredFocus(cardRef, reqId, viaComposer ? composerFocusTarget : questionFocusTarget, true)
  const picks = useComposerFormPicks()

  useEffect(() => {
    if (!viaComposer) return undefined
    setComposerQuestion(reqId)
    return () => releaseComposerQuestion(reqId)
  }, [reqId, viaComposer])

  const optionsOnly = !!(req.nativeConfirmation || req.packageConsentIds)
  const digitOptions = useMemo(
    () => (!optionsOnly && !req.form?.length && (req.method === 'select' || req.method === 'input') ? req.options ?? [] : []),
    [optionsOnly, req.form, req.method, req.options]
  )
  const pickDigit = useRef<(value: string) => void>(() => undefined)
  useEffect(() => {
    if (collapsed || busy || expired || digitOptions.length === 0) return undefined
    const claim = claimDigitKeys()
    const onKey = (event: KeyboardEvent): void => {
      if (!claim.owns() || keyYieldsToModal()) return
      const index = digitChoiceIndex(event, digitOptions.length)
      if (index === null) return
      event.preventDefault()
      pickDigit.current(digitOptions[index])
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      claim.release()
    }
  }, [collapsed, busy, expired, digitOptions])

  if (expired) return null

  const extend = (): void => {
    void extendUi(reqId, UI_TIMEOUT_EXTEND).then((ok) => {
      if (!ok) { setExpired(true); return }
      setBump((n) => n + 1)
    })
  }

  const answer = (res: { value?: string; confirmed?: boolean; cancelled?: boolean }): void => {
    if (answered.current) return
    answered.current = true
    setBusy(true)
    void answerUi({ id: reqId, ...res }).then((delivered) => {
      if (delivered) return
      answered.current = false
      setBusy(false)
    })
  }
  const selectOption = (index: number, clickCount: number): void => {
    const response = optionClickAnswer(req, index, clickCount)
    if (response) answer(response)
  }
  pickDigit.current = (value) => answer({ value })

  const promoted = !req.title && !!req.message && !req.message.includes('\n')
  const title = req.title
    ?? (promoted ? req.message : null)
    ?? (req.form?.length ? t('qf.title') : req.method === 'select' ? t('q.select') : req.method === 'confirm' ? t('q.confirm') : req.method === 'editor' ? t('q.editor') : t('q.input'))

  const text = draft || req.prefill || ''
  const trimmed = text.trim()
  const canSubmit = req.method === 'select' ? trimmed.length > 0 : req.method === 'input' || req.method === 'editor' ? trimmed.length > 0 : false
  const known = INTERACTIVE.has(req.method) || !!req.form?.length

  const onSubmitKey = (e: React.KeyboardEvent): void => {
    if (e.key !== 'Enter') return
    if (composing.current || e.nativeEvent.isComposing) return
    if (canSubmit) answer({ value: trimmed })
  }

  // 卡片和下面的输入框之间只留一行指引，不再隔一排按钮；提交在输入框右下角
  const bridgeText = (): string => {
    const kind = formField ? req.form?.find((f) => f.name === formField)?.kind : req.options?.length ? 'select' : 'text'
    if (kind === 'select') return t('q.bridgeSelect')
    if (kind === 'choice') return t('q.bridgeChoice')
    if (kind === 'multi') return picks ? t('q.bridgeMultiPicked', { n: picks }) : t('q.bridgeMulti')
    return t('q.answerBelow')
  }

  const needsApproval = req.purpose === 'approval' || (req.sensitive === true && !req.form?.length)

  return (
    <Card
      ref={cardRef}
      padding="none"
      tone={req.sensitive === true ? 'ask' : undefined}
      className={`v3-qcard ${collapsed ? 'collapsed' : ''}`}
      data-testid="v3-question"
      data-sensitive={req.sensitive === true || undefined}
      role="alertdialog"
      aria-labelledby={titleId}
      tabIndex={-1}
    >
      <CardHead className="v3-qhead">
        <CardStatus
          tone="ask"
          icon={<Icon name={req.purpose === 'approval' ? 'shield' : req.method === 'confirm' ? 'alert' : 'message'} size={14} />}
          data-purpose={req.purpose}
          data-testid="v3-question-badge"
        >
          {needsApproval ? tt('awaitApproval') : tt('awaitAnswer')}
        </CardStatus>
        <CardTitle className="v3-qtitle" id={titleId}>{title}</CardTitle>
        {deadline || page.total > 1 || viaComposer ? (
          <CardMeta>
            {viaComposer && !collapsed ? (
              <Button size="xs" variant="ghost" isDisabled={busy} onPress={() => answer({ cancelled: true })} data-testid="v3-question-skip">{t('q.skip')}</Button>
            ) : null}
            {deadline ? (
              <span className="v3-qtimer-wrap">
                {bump > 0 ? <span className="v3-qbump" key={bump} role="status">{t('q.extendBump')}</span> : null}
                <button
                  type="button"
                  className={`v3-qtimer ${remaining <= 30_000 ? 'low' : ''}`}
                  data-testid="v3-question-timer"
                  data-remaining={Math.ceil(remaining / 1000)}
                  aria-label={t('q.timeLeft', { time: formatCountdown(remaining) })}
                  onClick={extend}
                >
                  <Icon name="clock" size={12} />
                  <span className="ui-num">{formatCountdown(remaining)}</span>
                </button>
              </span>
            ) : null}
            {page.total > 1 ? (
              <span className="v3-qpage" data-testid="v3-question-page">
                <IconButton size="sm" aria-label={t('q.prev')} isDisabled={page.index === 0} onPress={onPrev} data-testid="v3-question-prev"><Icon name="chevron-left" size={14} /></IconButton>
                <span className="v3-qpage-n ui-num">{t('q.page', { i: page.index + 1, n: page.total })}</span>
                <IconButton size="sm" aria-label={t('q.nextPage')} isDisabled={page.index >= page.total - 1} onPress={onNext} data-testid="v3-question-next"><Icon name="chevron-right" size={14} /></IconButton>
              </span>
            ) : null}
          </CardMeta>
        ) : null}
        <CardControl>
          <IconButton
            size="sm"
            aria-label={collapsed ? t('q.expand') : t('q.collapse')}
            aria-expanded={!collapsed}
            onPress={() => setCollapsed(!collapsed)}
            data-testid="v3-question-toggle"
          >
            <CardChevron />
          </IconButton>
        </CardControl>
      </CardHead>

      {deferred ? (
        <p className="v3-typing-defer" role="status" data-testid="v3-typing-defer">
          {t('session.typingDefer.hint', { keys: cardFocusKeysText(isMacPlatform()) })}
        </p>
      ) : null}
      {collapsed ? <div className="v3-qmini">{t('q.collapsed', { n: page.total })}</div> : null}
      {(
        <div className="v3-qbody" data-testid="v3-question-body" hidden={collapsed}>
          {req.message && !promoted ? <div className="v3-qmsg">{req.message}</div> : null}

          {req.form?.length ? (
            <QuestionForm
              draftId={reqId}
              fields={req.form as QuestionField[]}
              question={req.message}
              busy={busy}
              submitLabel={page.total > 1 ? t('q.next') : t('q.submit')}
              onSubmit={(json) => answer({ value: json })}
              onSkip={() => answer({ cancelled: true })}
              composer={formField ? { requestId: reqId, field: formField } : undefined}
            />
          ) : null}

          {!req.form?.length && (req.method === 'select' || req.method === 'input') && req.options?.length ? (
            <div className="v3-qoptions-list">
              {req.options.map((o, i) => (
                <button
                  type="button"
                  key={`${i}:${o}`}
                  className="v3-qoption-row"
                  disabled={busy}
                  onKeyDown={(event) => {
                    if (repeatedOptionKey(event)) event.preventDefault()
                    else if (viaComposer) typeIntoComposer(event)
                  }}
                  onClick={(event) => selectOption(i, event.detail)}
                  data-testid={`v3-question-option-${i}`}
                >
                  <span className="v3-qoption-t">{o}</span>
                  {!optionsOnly && i < 9 ? <Kbd className="v3-qoption-n" aria-hidden>{i + 1}</Kbd> : null}
                </button>
              ))}
            </div>
          ) : null}

          {!optionsOnly && !viaComposer && !req.form?.length && (req.method === 'select' || req.method === 'input') ? (
            <TextField
              data-testid={req.method === 'select' ? 'v3-question-custom' : 'v3-question-input'}
              aria-label={req.placeholder || (req.method === 'select' ? t('q.customReply') : title)}
              placeholder={req.placeholder ?? (req.method === 'select' ? t('q.customReply') : '')}
              value={text}
              onChange={(value) => setUiDraft(reqId, value)}
              onCompositionStart={() => { composing.current = true }}
              onCompositionEnd={() => { composing.current = false }}
              onKeyDown={onSubmitKey}
            />
          ) : null}

          {req.method === 'editor' ? (
            <TextArea
              data-testid="v3-question-editor"
              aria-label={title}
              rows={6}
              value={text}
              onChange={(value) => setUiDraft(reqId, value)}
              onCompositionStart={() => { composing.current = true }}
              onCompositionEnd={() => { composing.current = false }}
            />
          ) : null}

          {!known ? <div className="v3-qmsg" data-testid="v3-question-unknown">{t('q.input')}</div> : null}
        </div>
      )}

      {viaComposer && !collapsed ? (
        <p className="v3-qbridge" data-testid="v3-question-answer-below">
          <Icon name="arrow-down" size={12} />
          <span>{bridgeText()}</span>
        </p>
      ) : null}

      {collapsed || optionsOnly || req.form?.length || viaComposer ? null : (
        <CardActions
          className="v3-qfoot"
          lead={<Button isDisabled={busy} onPress={() => answer({ cancelled: true })} data-testid="v3-question-skip">{t('q.skip')}</Button>}
        >
          {req.method === 'confirm' ? (
            <>
              <Button isDisabled={busy} onPress={() => answer({ confirmed: false })}>{t('ui.no')}</Button>
              <Button variant="primary" isDisabled={busy} onPress={() => answer({ confirmed: true })} data-testid="v3-question-submit">{t('ui.yes')}</Button>
            </>
          ) : null}
          {!viaComposer && (req.method === 'input' || req.method === 'editor' || req.method === 'select') ? (
            <Button variant="primary" isDisabled={busy || !canSubmit} onPress={() => answer({ value: trimmed })} data-testid="v3-question-submit">
              {page.total > 1 ? t('q.next') : t('q.submit')}
            </Button>
          ) : null}
          {!known ? <Button isDisabled={busy} onPress={() => answer({ cancelled: true })} data-testid="v3-question-dismiss">{t('q.skip')}</Button> : null}
        </CardActions>
      )}
    </Card>
  )
}
