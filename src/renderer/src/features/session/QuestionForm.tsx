import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { createPortal } from 'react-dom'
import { useT } from '../../i18n'
import { QUESTION_PLAIN_KEY, type QuestionField, type QuestionFieldOption } from '../../../../shared/question-form'
import { Button, IconButton, Kbd, Slider, TextField } from '../../ui'
import { CardActions } from '../../ui/Card'
import { CheckIcon } from '../../ui/icons'
import { clearComposerText, focusComposerEditor, onComposerText, readComposerText, releaseComposerQuestion, setComposerFormAnswer, setComposerFormPage, setComposerQuestion, stowChatDraft, writeComposerText } from './question-composer'
import { Icon } from './Icon'
import { claimDigitKeys, digitChoiceIndex } from './question-keys'
import { isTypingKey } from './typing-guard'
import { OptionCopy, OptionPreviews } from './QuestionOption'
import { useAskDrafts } from './ask-drafts'
import { composerSubmitIdentity } from '../../state/composer-recovery'
import { useStore } from '../../state/store'
import { initialFormValues, isBlankAnswer, isMaskedField, keepTyped, stepForm, typedAnswer, type FormValue } from '../../../../shared/question-answers'
import { keyYieldsToModal } from '../../lib/modalLayer'

type Value = FormValue

export function QuestionForm({ requestId, fields, question, titled, onPage, busy, submitLabel, onSubmit, stepsSlot }: {
  /** 填了一半的内容也按它存，切会话回来还在 */
  requestId: string
  fields: QuestionField[]
  question?: string
  /** 卡片标题就是当前这一项的问题 */
  titled?: boolean
  onPage?: (page: number) => void
  busy: boolean
  submitLabel: string
  onSubmit: (json: string) => void
  stepsSlot?: HTMLElement | null
}): JSX.Element {
  const t = useT()
  const saved = useAskDrafts.getState().forms[requestId]
  const [values, setValues] = useState<Record<string, Value>>(() => ({
    ...initialFormValues(fields),
    ...saved?.values
  }))
  const [other, setOther] = useState<Record<string, string>>(() => saved?.other ?? {})
  const [missing, setMissing] = useState<string[]>([])
  const [plain, setPlain] = useState<string[]>(() => saved?.plain ?? [])
  const edited = useRef(!!saved)
  const paged = fields.length > 1
  const [page, setPage] = useState(() => Math.min(saved?.page ?? 0, fields.length - 1))
  const [peek, setPeek] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const turned = useRef(false)
  const current = fields[page]
  // 密文页让出主输入框，在卡片的密码框里填
  const masked = isMaskedField(current, plain)
  // 提问出现时输入框里已有的字是聊天草稿，不当成答案
  const [chatDraft] = useState(() => ({ text: saved || masked ? '' : readComposerText() }))
  const stowDraft = (): boolean => {
    if (!chatDraft.text.trim() || readComposerText() !== chatDraft.text) return false
    stowChatDraft(requestId, chatDraft.text)
    chatDraft.text = ''
    clearComposerText()
    return true
  }
  const chat = useRef(saved?.chat)
  const keepChat = (): void => {
    const text = readComposerText()
    const identity = composerSubmitIdentity(useStore.getState())
    chat.current = text ? { text, restore: () => useStore.getState().recoverComposerInput({ identity, text, attachments: [] }) } : undefined
    edited.current = true
  }
  useEffect(() => {
    if (masked) return undefined
    setComposerQuestion(requestId)
    return () => releaseComposerQuestion(requestId)
  }, [requestId, masked])
  // 主输入框只有一个：离开一页时把字存回那一页，进入时再取出来
  const turnTo = (next: number, submitted?: string): void => {
    if (!masked) {
      const typed = submitted ?? (stowDraft() ? '' : readComposerText())
      const kept = keepTyped(current, typed, { values, other, plain })
      edited.current = true
      setValues(kept.values)
      setOther(kept.other)
    }
    if (masked) keepChat()
    turned.current = true
    setPeek(null)
    setPage(next)
    onPage?.(next)
  }
  // 翻页后接着用键盘答；首次出现时的焦点由卡片决定
  useEffect(() => {
    if (!turned.current) return undefined
    turned.current = false
    writeComposerText(masked ? chat.current?.text ?? '' : typedAnswer(current, { values, other, plain }))
    if (masked) chat.current = undefined
    const field = rootRef.current?.querySelector('.v3-qfield')
    const target = field?.querySelector<HTMLElement>('.v3-qoption.on') ?? field?.querySelector<HTMLElement>('.v3-qoption, input, textarea')
    if (!target) {
      focusComposerEditor()
      return undefined
    }
    target.focus({ preventScroll: true })
    if (document.activeElement === target) return undefined
    // 滑块量好尺寸前是隐藏的，第一帧接不住焦点
    const frame = requestAnimationFrame(() => target.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(frame)
  }, [page, masked])

  useEffect(() => {
    if (!edited.current) return
    // 密文不进草稿：切回来要重新输入
    const kept = Object.fromEntries(Object.entries(values).filter(([name]) => !fields.some((f) => f.name === name && f.kind === 'secret' && !plain.includes(name))))
    useAskDrafts.getState().saveForm(requestId, { values: kept, other, plain, page, chat: chat.current })
  }, [requestId, fields, values, other, plain, page])

  const set = (name: string, value: Value): void => {
    edited.current = true
    setValues((prev) => ({ ...prev, [name]: value }))
    setMissing((prev) => prev.filter((n) => n !== name))
  }

  // 答完当前页：还有下一页就翻过去，最后一页才提交。返回 true 时主输入框清空
  const step = (typed?: string): boolean => {
    if (busy) return false
    const result = stepForm(fields, page, { values, other, plain }, typed)
    if (result.kind === 'missing') { setMissing([current.name]); return false }
    if (result.kind === 'turn') {
      setMissing(result.missing)
      turnTo(result.page, typed)
    } else onSubmit(JSON.stringify(plain.length ? { ...result.data, [QUESTION_PLAIN_KEY]: plain } : result.data))
    return true
  }
  const advance = (): void => {
    const typed = masked ? undefined : readComposerText()
    if (step(typed) && typed?.trim()) clearComposerText()
  }
  const latest = useRef(step)
  latest.current = step
  useEffect(() => setComposerFormAnswer(requestId, (text) => latest.current(text)), [requestId])

  // 在输入框里写了字，就收起这一项的「请先填写」
  const composerField = masked ? undefined : current.name
  useEffect(() => composerField ? onComposerText((hasText) => {
    if (hasText) setMissing((prev) => (prev.includes(composerField) ? prev.filter((n) => n !== composerField) : prev))
  }) : undefined, [composerField])

  // 卡片里不放按钮：当前页的情况报给主输入框，数字键勾选，回车往下走，直接打字转到输入框
  const pickField = current.kind === 'choice' || current.kind === 'multi' ? current : undefined
  const picked = pickField ? values[pickField.name] : undefined
  const pickCount = Array.isArray(picked) ? picked.length : picked ? 1 : 0
  const kind = current.kind === 'secret' ? 'text' : current.kind
  const ready = !!current.optional || !isBlankAnswer(values[current.name])
  const last = page === fields.length - 1
  const pageState = useMemo(() => ({ kind, picks: pickCount, ready, last }), [kind, pickCount, ready, last])
  useEffect(() => setComposerFormPage(requestId, pageState), [requestId, pageState])
  // 按上一次状态翻转：连点、数字键连按都不会丢勾选
  const flip = (f: QuestionField, label: string): void => {
    edited.current = true
    const drafted = stowDraft()
    if (f.kind !== 'multi') {
      // 自己写的字优先于选项，不清掉的话选中了也不算数
      if (!drafted && readComposerText()) clearComposerText()
      setOther((prev) => ({ ...prev, [f.name]: '' }))
    }
    setValues((prev) => {
      const v = prev[f.name]
      if (f.kind !== 'multi') return { ...prev, [f.name]: v === label ? '' : label }
      const list = v as string[]
      return { ...prev, [f.name]: list.includes(label) ? list.filter((x) => x !== label) : [...list, label] }
    })
    setMissing((prev) => prev.filter((n) => n !== f.name))
  }
  const toggle = useRef<(index: number) => void>(() => undefined)
  toggle.current = (index) => {
    const raw = pickField?.options?.[index]
    if (pickField && raw !== undefined) flip(pickField, typeof raw === 'string' ? raw : raw.label)
  }
  const pickOptions = pickField?.options?.length ?? 0
  useEffect(() => {
    if (!pickOptions || busy) return undefined
    const claim = claimDigitKeys()
    const onKey = (event: KeyboardEvent): void => {
      if (!claim.owns() || keyYieldsToModal()) return
      const index = digitChoiceIndex(event, pickOptions)
      if (index === null) return
      event.preventDefault()
      toggle.current(index)
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      claim.release()
    }
  }, [pickOptions, busy])
  const optionKey = (event: React.KeyboardEvent<HTMLButtonElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
      // 逐页答时，还没选就让回车选中这一项，选过了再按才翻页
      if (paged && !event.repeat && !pickCount && !readComposerText().trim()) return
      event.preventDefault()
      if (!event.repeat) advance()
      return
    }
    if (event.key.length !== 1 || event.key === ' ' || /^[1-9]$/.test(event.key) || !isTypingKey(event)) return
    focusComposerEditor()
  }

  return (
    <div
      ref={rootRef}
      className="v3-qform"
      data-testid="v3-question-form"
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.repeat || event.nativeEvent.isComposing || !(event.target instanceof HTMLInputElement)) return
        event.preventDefault()
        advance()
      }}
    >
      {paged && stepsSlot ? createPortal(
        <span className="v3-qsteps" data-testid="v3-question-steps">
          <IconButton size="sm" aria-label={t('qf.back')} isDisabled={busy || page === 0} onPress={() => turnTo(page - 1)} data-testid="v3-question-form-back"><Icon name="chevron-left" size={14} /></IconButton>
          {fields.map((f, i) => (
            <button
              key={f.name}
              type="button"
              className="v3-qstep"
              data-done={i < page || undefined}
              aria-current={i === page ? 'step' : undefined}
              aria-label={t('qf.step', { i: i + 1, n: fields.length, label: f.label })}
              disabled={busy}
              onClick={() => { if (i !== page) turnTo(i) }}
            />
          ))}
          <IconButton size="sm" aria-label={t('qf.forward')} isDisabled={busy || last} onPress={() => turnTo(page + 1)} data-testid="v3-question-form-forward"><Icon name="chevron-right" size={14} /></IconButton>
        </span>,
        stepsSlot
      ) : null}
      <div className="v3-qform-fields" key={page} data-paged={paged || undefined}>
        {[current].map((f) => {
          const v = values[f.name]
          const bad = missing.includes(f.name)
          const label = titled || f.label === question?.trim() ? null : f.label
          const optional = f.optional ? <span className="v3-qoptional">{t('qf.optional')}</span> : null
          const errId = `v3qf-${f.name}-err`
          const describedBy = bad ? errId : undefined
          const compares = f.kind === 'choice' && f.options!.some((o) => o.preview)
          const previewId = `v3qf-${f.name}-preview`
          return (
            <div key={f.name} className={`v3-qfield${bad ? ' missing' : ''}`}>
              {!label && !optional ? null : f.kind === 'range' || !label ? (
                <span className="v3-qfield-label">{label}{optional}</span>
              ) : (
                <label className="v3-qfield-label" htmlFor={`v3qf-${f.name}`}>{label}{optional}</label>
              )}

              {f.kind === 'choice' || f.kind === 'multi' ? (
                <div className={compares ? 'v3-qcompare' : undefined}>
                  <div className="v3-qoptions" role="group" aria-label={f.label} aria-describedby={bad ? errId : undefined} onPointerLeave={compares ? () => setPeek(null) : undefined}>
                    {f.options!.map((raw, i) => {
                      const o: QuestionFieldOption = typeof raw === 'string' ? { label: raw } : raw
                      const on = f.kind === 'multi' ? (v as string[]).includes(o.label) : v === o.label
                      return (
                        <button
                          key={o.label}
                          type="button"
                          className={`v3-qoption${on ? ' on' : ''}`}
                          data-kind={f.kind}
                          aria-pressed={on}
                          disabled={busy}
                          // 鼠标点选不抢走输入框的焦点，点完接着打字或回车
                          onPointerDown={(event) => { if (event.pointerType === 'mouse' && document.activeElement?.closest('[data-testid="composer-input"]')) event.preventDefault() }}
                          onKeyDown={optionKey}
                          onPointerEnter={compares ? () => setPeek(o.label) : undefined}
                          onFocus={compares ? () => setPeek(o.label) : undefined}
                          aria-describedby={o.preview ? `${previewId}-${i}` : undefined}
                          onClick={() => flip(f, o.label)}
                        >
                          <span className="v3-qcheck" aria-hidden>{on && f.kind === 'multi' ? <CheckIcon size={10} /> : null}</span>
                          <OptionCopy option={o} />
                          {i < 9 ? <Kbd className="v3-qoption-n" aria-hidden>{i + 1}</Kbd> : null}
                        </button>
                      )
                    })}
                  </div>
                  {compares ? <OptionPreviews idPrefix={previewId} options={f.options!} active={peek ?? ((v as string) || f.options![0].label)} /> : null}
                </div>
              ) : f.kind === 'range' ? (
                <Slider
                  aria-label={f.label}
                  minValue={f.min ?? 0}
                  maxValue={f.max ?? 100}
                  step={f.step ?? 1}
                  value={Number(v)}
                  isDisabled={busy}
                  isInvalid={bad}
                  showValue
                  thumbLabels={[f.label]}
                  aria-describedby={describedBy}
                  onChange={(next) => set(f.name, String(Array.isArray(next) ? next[0] : next))}
                />
              ) : masked ? (
                <div className="v3-qsecret">
                  <TextField
                    id={`v3qf-${f.name}`}
                    aria-label={f.label}
                    type="password"
                    value={v as string}
                    isDisabled={busy}
                    isInvalid={bad}
                    aria-describedby={describedBy}
                    onChange={(text) => set(f.name, text)}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={f.placeholder}
                    inputProps={{ 'data-testid': 'v3-question-secret' }}
                  />
                  <div className="v3-qsecret-foot">
                    <span>{t('qf.secretHint')}</span>
                    {f.detected ? <Button size="xs" variant="ghost" isDisabled={busy} onPress={() => {
                      edited.current = true
                      turned.current = true
                      keepChat()
                      setPlain((prev) => [...prev, f.name])
                    }} data-testid="v3-question-secret-plain">{t('qf.secretPlain')}</Button> : null}
                  </div>
                </div>
              ) : kind === 'text' ? null : (
                <TextField
                  id={`v3qf-${f.name}`}
                  aria-label={f.label}
                  type={f.kind === 'date' ? 'date' : 'number'}
                  value={v as string}
                  isDisabled={busy}
                  isInvalid={bad}
                  aria-describedby={describedBy}
                  onChange={(text) => set(f.name, text)}
                  placeholder={f.placeholder}
                  inputProps={{ min: f.min, max: f.max, step: f.step }}
                />
              )}
              {bad ? <span className="v3-qerror" id={errId} role="alert">{t('qf.required')}</span> : null}
            </div>
          )
        })}
      </div>
      {masked ? (
        <CardActions className="v3-qfoot">
          <Button variant="primary" isDisabled={busy} onPress={advance} data-testid={last ? 'v3-question-form-submit' : 'v3-question-form-next'}>{last ? submitLabel : t('q.next')}</Button>
        </CardActions>
      ) : null}
    </div>
  )
}
