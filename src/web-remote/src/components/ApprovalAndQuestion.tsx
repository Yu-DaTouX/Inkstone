import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { QUESTION_PLAIN_KEY, type QuestionField, type QuestionFieldOption } from '@shared/question-form'
import { initialFormValues, isBlankAnswer, isMaskedField, keepTyped, stepForm, typedAnswer, type FormAnswers } from '@shared/question-answers'
import { monoRuns } from '@shared/mono-cells'
import { approvalCardText } from '@shared/approval'
import type { RemoteAnswer, RemotePendingQuestion } from '@shared/remote-protocol'
import { Input } from '@coss/input'
import { AlertCircle, CheckIcon, ChevronDown, ChevronLeft, ChevronUp, Clock, FolderOpen, MessageSquare, ShieldCheck } from '@icons'
import type { ComposerAnswerTarget } from './Composer'
import { Btn, CardStatus } from './DesktopUi'

interface ParsedApproval {
  kind?: string
  tool?: string
  detail?: string
  reasons?: string[]
  cwd?: string
  sessionGrant?: boolean
}

function parseApprovalMessage(message?: string): ParsedApproval | null {
  if (!message) return null
  try {
    const parsed = JSON.parse(message) as ParsedApproval
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

export function isApprovalQuestion(q: RemotePendingQuestion): boolean {
  return q.sensitive === true && q.method === 'confirm'
}

// 和桌面端一样走主输入框回答：选择题、填空题、表单都算，确认题不算。几张同时等着时，点过哪张就答哪张
export function composerQuestion(questions: readonly RemotePendingQuestion[], chosen: string | null): RemotePendingQuestion | null {
  const list = questions.filter((q) => q.method !== 'confirm' && (q.form?.length ? !q.sensitive || (!!q.approvalDigest && q.protectedKind === 'input') : !q.sensitive && !q.protectedKind))
  return list.find((q) => q.id === chosen) ?? list[0] ?? null
}

// 工作目录只留最后两段，和桌面端审批卡一致
function shortCwd(cwd: string): string {
  const parts = cwd.split(/[\\/]/).filter(Boolean)
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : cwd
}

function clock(sec: number): string {
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`
}

function RecommendedBadge(): ReactElement {
  return <span className="v3-qrec">推荐</span>
}

function StructuredForm({
  id,
  active,
  onTarget,
  fields,
  question,
  titled,
  onPage,
  busy,
  onSubmit,
  stepsSlot
}: {
  id: string
  /** 几张卡同时等着时，主输入框只回答这一张 */
  active: boolean
  onTarget: (target: ComposerAnswerTarget | null) => void
  fields: readonly QuestionField[]
  question: string
  /** 卡片标题就是当前这一项的问题 */
  titled: boolean
  onPage: (page: number) => void
  busy: boolean
  onSubmit: (json: string) => void
  stepsSlot: HTMLElement | null
}): ReactElement {
  const [answers, setAnswers] = useState<FormAnswers>(() => ({ values: initialFormValues(fields), other: {}, plain: [] }))
  const { values, plain } = answers
  const form = useRef<HTMLDivElement>(null)
  const [missing, setMissing] = useState<string[]>([])
  const [page, setPage] = useState(0)
  const [clearToken, setClearToken] = useState<string>()
  useEffect(() => onPage(page), [page, onPage])
  const current = fields[page]
  const last = page === fields.length - 1
  // 密文页让出主输入框，在卡片的密码框里填
  const masked = isMaskedField(current, plain)

  const setVal = (name: string, value: string | string[], other = answers.other): void => {
    setAnswers((prev) => ({ ...prev, values: { ...prev.values, [name]: value }, other }))
    setMissing((prev) => prev.filter((n) => n !== name))
  }

  const step = (typed?: string): boolean => {
    if (busy) return false
    const result = stepForm(fields, page, answers, typed)
    if (result.kind === 'missing') {
      setMissing([current.name])
      requestAnimationFrame(() => form.current?.querySelector('.missing')?.scrollIntoView({ block: 'start' }))
      return false
    }
    if (result.kind === 'submit') {
      onSubmit(JSON.stringify(plain.length ? { ...result.data, [QUESTION_PLAIN_KEY]: plain } : result.data))
      return false
    }
    if (typed !== undefined) setAnswers((prev) => ({ ...prev, ...keepTyped(current, typed, prev) }))
    setMissing(result.missing)
    setPage(result.page)
    return true
  }
  const latest = useRef(step)
  latest.current = step

  const kind = current.kind === 'secret' ? 'text' : current.kind
  const ready = !!current.optional || !isBlankAnswer(values[current.name])
  const seed = masked ? '' : typedAnswer(current, answers)
  const placeholder = kind === 'choice' ? '选择上方选项，或在这里输入回答'
    : kind === 'multi' ? '可多选，也可以在这里补充回答'
      : kind === 'text' ? current.placeholder || '回答上面的问题' : '在上方填写，或在这里输入'
  useEffect(() => {
    if (!active || masked) return undefined
    onTarget({ id: `${id}:${page}`, placeholder, ready, seed, clearToken, label: last ? '提交回答' : '下一步', onSubmit: async (text) => latest.current(text) })
    return () => onTarget(null)
  }, [active, masked, id, page, placeholder, ready, seed, clearToken, last, onTarget])

  return (
    <div ref={form} className="v3-qform" data-testid="remote-question-form">
      {fields.length > 1 && stepsSlot ? createPortal(
        <span className="v3-qsteps" role="group" aria-label={`第 ${page + 1} 项，共 ${fields.length} 项`}>
          <Btn variant="ghost" size="sm" icon aria-label="上一项" disabled={busy || page === 0} onClick={() => setPage(page - 1)}><ChevronLeft size={14} /></Btn>
          {fields.map((f, i) => <span key={f.name} className="v3-qstep" data-done={i < page || undefined} aria-current={i === page ? 'step' : undefined} />)}
          <span className="rw-steps-balance" aria-hidden />
        </span>,
        stepsSlot
      ) : null}
      {[current].map((f) => {
        const v = values[f.name]
        const compares = f.kind === 'choice' && f.options?.some((o) => o.preview)
        const bad = missing.includes(f.name)
        return (
          <div key={f.name} className={`v3-qfield${bad ? ' missing' : ''}`}>
            {(!titled && f.label !== question.trim()) || f.optional ? (
              <span className="v3-qfield-label">
                {titled || f.label === question.trim() ? null : f.label}
                {f.optional ? <span className="v3-qoptional">选填</span> : null}
              </span>
            ) : null}

            {f.kind === 'choice' || f.kind === 'multi' ? (
              <div className={compares ? 'v3-qcompare' : undefined}>
                <div className="v3-qoptions" role="group" aria-label={f.label}>
                  {(f.options ?? []).map((raw) => {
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
                        onClick={() => {
                          if (f.kind === 'multi') setVal(f.name, on ? (v as string[]).filter((x) => x !== o.label) : [...(v as string[]), o.label])
                          else {
                            // 自己写的字优先于选项，不清掉的话选中了也不算数
                            setVal(f.name, on ? '' : o.label, { ...answers.other, [f.name]: '' })
                            setClearToken(`${id}:${page}:${Date.now()}`)
                          }
                        }}
                      >
                        <span className="v3-qcheck" aria-hidden>{on && f.kind === 'multi' ? <CheckIcon size={10} /> : null}</span>
                        <span className="v3-qoption-label">{o.label}{o.recommended ? <RecommendedBadge /> : null}</span>
                        {o.description ? <span className="v3-qoption-desc">{o.description}</span> : null}
                      </button>
                    )
                  })}
                </div>
                {compares ? (
                  <div className="v3-qpreviews">
                    {f.options?.map((o, i) => o.preview ? (
                      <pre key={o.label} className="v3-qpreview" data-on={(v ? v === o.label : i === 0) || undefined}>{monoRuns(o.preview).map((run, k) => run.wide || run.symbol ? <span key={k} className={run.wide ? 'v3-qpreview-wide' : 'v3-qpreview-symbol'}>{run.text}</span> : run.text)}</pre>
                    ) : null)}
                  </div>
                ) : null}
              </div>
            ) : f.kind === 'range' ? (
              <div className="rw-range">
                <input
                  type="range"
                  aria-label={f.label}
                  min={f.min ?? 0}
                  max={f.max ?? 100}
                  step={f.step ?? 1}
                  disabled={busy}
                  value={Number(v)}
                  onChange={(e) => setVal(f.name, e.target.value)}
                />
                <span className="ui-num">{v}</span>
              </div>
            ) : masked ? (
              <div className="v3-qsecret">
                <Input
                  type="password"
                  aria-label={f.label}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={f.placeholder}
                  disabled={busy}
                  value={v as string}
                  onChange={(e) => setVal(f.name, e.target.value)}
                  data-testid="remote-question-secret"
                />
                <div className="v3-qsecret-foot">
                  <span>只留在电脑进程内存，不进聊天记录</span>
                  {f.detected ? (
                    <Btn size="xs" variant="ghost" disabled={busy} onClick={() => setAnswers((prev) => ({ ...prev, plain: [...prev.plain, f.name] }))}>
                      这不是密钥
                    </Btn>
                  ) : null}
                </div>
              </div>
            ) : kind === 'text' ? null : (
              <Input
                type={f.kind === 'date' ? 'date' : 'number'}
                inputMode={f.kind === 'number' ? 'decimal' : undefined}
                aria-label={f.label}
                min={f.min}
                max={f.max}
                step={f.step}
                placeholder={f.placeholder}
                disabled={busy}
                value={v as string}
                onChange={(e) => setVal(f.name, e.target.value)}
              />
            )}
            {bad ? <span className="v3-qerror" role="alert">请填写或选择此项</span> : null}
          </div>
        )
      })}
      {masked ? (
        <div className="ui-card__actions v3-qfoot">
          <div className="ui-card__actions-main">
            <Btn variant="primary" disabled={busy} onClick={() => step()} data-testid={last ? 'remote-question-form-submit' : 'remote-question-form-next'}>{last ? '提交' : '下一步'}</Btn>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function ErrorLine({ text }: { text?: string }): ReactElement | null {
  return text ? <div className="v3-qerror rw-ask-error" role="alert" data-testid="remote-ask-error">{text}</div> : null
}

function ApprovalCard({
  q,
  left,
  busy,
  error,
  run,
  onApprove
}: {
  q: RemotePendingQuestion
  left: number
  busy: boolean
  error?: string
  run: (fn: () => Promise<void>) => void
  onApprove: ApprovalAndQuestionProps['onApprove']
}): ReactElement {
  const approval = parseApprovalMessage(q.message)
  const { headline, reasons } = approvalCardText({ kind: approval?.kind, title: q.title, reasons: approval?.reasons ?? [], detail: approval?.detail })
  const title = headline || '确认操作'
  const detail = approval?.detail ?? (approval ? '' : q.message)
  const timeout = q.onTimeout === 'deny' ? '后拒绝' : q.onTimeout === 'review' ? '后转审' : '后超时'
  const [more, setMore] = useState(false)
  const anchor = useRef<{ button: HTMLButtonElement; top: number } | null>(null)
  useLayoutEffect(() => {
    if (!anchor.current) return
    const { button, top } = anchor.current
    anchor.current = null
    // 只补偿用户展开的这一行，不在卡片出现时把长命令滚走。
    const list = button.closest('.rw-ask-list')
    if (list) list.scrollTop += button.getBoundingClientRect().top - top
  }, [more])
  return (
    <div role="alertdialog" aria-label={title} className="ui-card ui-card--pad-md v3-approval" data-kind={approval?.kind ?? 'command'} data-testid="remote-approval-card">
      <div className="ui-card__head v3-approval-head">
        <CardStatus tone="ask" icon={<ShieldCheck size={14} />}>等你确认</CardStatus>
        <span className="ui-card__title v3-approval-title">{title}</span>
        {left > 0 ? (
          <span className="ui-card__meta">
            <span className="v3-approval-wait">
              <Clock size={12} />
              <span className="ui-num">{clock(left).replace(/^0/, '')} {timeout}</span>
            </span>
          </span>
        ) : null}
      </div>
      <div className="ui-card__body v3-approval-body">
        {reasons.length ? (
          <ul className="v3-approval-reasons" aria-label="为什么需要确认">
            {reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        ) : null}
        {approval?.cwd ? (
          <div className="v3-approval-cwd" title={`工作目录：${approval.cwd}`}><FolderOpen size={14} /><span>{shortCwd(approval.cwd)}</span></div>
        ) : null}
        {detail ? (
          <pre className="ui-card__code v3-approval-detail" title={detail}>{detail}</pre>
        ) : null}
      </div>
      <div className="ui-card__actions v3-approval-foot">
        <div className="ui-card__actions-lead">
          <Btn disabled={busy} onClick={() => run(() => onApprove(q, false))} data-testid="remote-approval-deny">拒绝</Btn>
        </div>
        <div className="ui-card__actions-main" data-more={more || undefined}>
          {approval?.sessionGrant ? (
            <Btn className="rw-allow-session" disabled={busy} onClick={() => run(() => onApprove(q, true, 'session'))} data-testid="remote-approval-allow-session">
              在此会话中允许
            </Btn>
          ) : null}
          <Btn variant="primary" disabled={busy} onClick={() => run(() => onApprove(q, true))} data-testid="remote-approval-allow-once">
            允许这一次
            <kbd className="ui-kbd v3-approval-kbd">Ctrl ↵</kbd>
          </Btn>
          {approval?.sessionGrant ? (
            <Btn variant="primary" icon className="rw-allow-more" disabled={busy} aria-label="其他允许方式" aria-expanded={more} onClick={({ currentTarget }) => {
              anchor.current = { button: currentTarget, top: currentTarget.getBoundingClientRect().top }
              setMore(v => !v)
            }}><ChevronDown size={16} /></Btn>
          ) : null}
        </div>
      </div>
      <ErrorLine text={error} />
    </div>
  )
}

function QuestionCard({
  q,
  left,
  busy,
  error,
  run,
  onAnswer,
  onProtected,
  answersInComposer,
  onChoose,
  onTarget
}: {
  q: RemotePendingQuestion
  left: number
  busy: boolean
  error?: string
  run: (fn: () => Promise<void>) => void
  onAnswer: ApprovalAndQuestionProps['onAnswer']
  onProtected: ApprovalAndQuestionProps['onProtected']
  answersInComposer: boolean
  onChoose: () => void
  onTarget: (target: ComposerAnswerTarget | null) => void
}): ReactElement {
  const [collapsed, setCollapsed] = useState(false)
  const [fieldPage, setFieldPage] = useState(0)
  // 和桌面端一致：没给标题时，一行的说明或当前这一项的问题就是标题
  const promoted = !q.title && !!q.message && !q.message.includes('\n')
  const fieldTitle = q.title || promoted ? undefined : q.form?.[fieldPage]?.label
  const title = q.title || (promoted ? q.message : fieldTitle) || 'Agent 提问'
  const secret = useRef<HTMLInputElement>(null)
  const paged = (q.form?.length ?? 0) > 1
  const [stepsSlot, setStepsSlot] = useState<HTMLElement | null>(null)
  let body: ReactNode = null
  if (q.sensitive && (!q.approvalDigest || !q.protectedKind)) {
    body = <div className="v3-qmsg">请在电脑上处理，或更新电脑端后重试。</div>
  } else if (q.protectedKind === 'input' && !q.form?.length) {
    body = (
      <div className="v3-qfield">
        <Input ref={secret} type="password" aria-label={title} autoComplete="off" spellCheck={false} disabled={busy}
          placeholder={q.placeholder} data-testid="remote-sensitive-input" />
        <Btn variant="primary" disabled={busy} onClick={() => {
          if (!secret.current) return
          const value = secret.current.value
          secret.current.value = ''
          run(() => onProtected(q, { kind: 'input', value }))
        }}>提交</Btn>
      </div>
    )
  } else if (q.form?.length) {
    body = (
      <StructuredForm
        id={q.id}
        active={answersInComposer}
        onTarget={onTarget}
        fields={q.form}
        question={q.message || q.title}
        titled={!!fieldTitle}
        onPage={setFieldPage}
        busy={busy}
        stepsSlot={stepsSlot}
        onSubmit={(json) => run(() => q.protectedKind === 'input'
          ? onProtected(q, { kind: 'input', value: json })
          : onAnswer(q.id, { value: json }))}
      />
    )
  } else if (q.method === 'confirm') {
    body = (
      <div className="ui-card__actions v3-qfoot">
        <div className="ui-card__actions-lead">
          <Btn disabled={busy} onClick={() => run(() => onAnswer(q.id, { confirmed: false }))}>取消</Btn>
        </div>
        <div className="ui-card__actions-main">
          <Btn variant="primary" disabled={busy} onClick={() => run(() => onAnswer(q.id, { confirmed: true }))}>确认</Btn>
        </div>
      </div>
    )
  } else if (q.options?.length) {
    body = (
      <div className="v3-qoptions-list">
        {q.options.map((opt, i) => (
          <button key={i} type="button" className="v3-qoption-row" disabled={busy}
            onKeyDown={event => { if (q.protectedKind && event.repeat) event.preventDefault() }}
            onClick={event => {
              if (q.protectedKind === 'package') {
                if (event.detail <= 1) run(() => onProtected(q, { kind: 'package', index: i, confirmed: true }))
              } else run(() => onAnswer(q.id, { value: opt }))
            }}>
            {q.protectedKind ? null : <span className="v3-qcheck" aria-hidden />}
            <span className="v3-qoption-copy">
              <span className="v3-qoption-label">{opt}{q.optionDetails?.[i]?.recommended ? <RecommendedBadge /> : null}</span>
              {q.optionDetails?.[i]?.description ? <span className="v3-qoption-desc">{q.optionDetails[i].description}</span> : null}
            </span>
            <kbd aria-hidden="true" className="ui-kbd v3-qoption-n">{i + 1}</kbd>
          </button>
        ))}
      </div>
    )
  }
  return (
    <div role="alertdialog" aria-label={title} className="ui-card ui-card--pad-none v3-qcard" data-testid="remote-question-card" onPointerDownCapture={onChoose} onFocusCapture={onChoose}>
      <div className="ui-card__head v3-qhead" data-steps={paged || undefined}>
        <CardStatus tone="ask" icon={q.method === 'confirm' ? <AlertCircle size={14} /> : <MessageSquare size={14} />}>等你回答</CardStatus>
        {paged ? <span className="v3-qsteps-slot" ref={setStepsSlot} hidden={collapsed} /> : null}
        <span className="ui-card__title v3-qtitle">{title}</span>
        <span className="ui-card__meta">
          {q.method !== 'confirm' ? (
            <Btn variant="ghost" size="xs" disabled={busy} onClick={() => run(() => onAnswer(q.id, { cancelled: true }))}>跳过</Btn>
          ) : null}
          {left > 0 ? (
            <span className="v3-approval-wait">
              <Clock size={12} />
              <span className="ui-num">{clock(left)}</span>
            </span>
          ) : null}
        </span>
        <span className="ui-card__control">
          <Btn variant="ghost" size="sm" icon aria-label={collapsed ? '展开问题面板' : '收起问题面板'} aria-expanded={!collapsed} onClick={() => setCollapsed((v) => !v)}>
            {collapsed ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </Btn>
        </span>
      </div>
      <div className="v3-qbody" hidden={collapsed}>
        {q.message && q.message !== title ? <div className="v3-qmsg">{q.message}</div> : null}
        {body}
        <ErrorLine text={error} />
      </div>
    </div>
  )
}

interface ApprovalAndQuestionProps {
  questions: readonly RemotePendingQuestion[]
  composerTargetId: string | null
  onChoose: (questionId: string) => void
  onTarget: (target: ComposerAnswerTarget | null) => void
  onApprove: (question: RemotePendingQuestion, confirmed: boolean, scope?: 'session') => Promise<void>
  onAnswer: (questionId: string, answer: RemoteAnswer) => Promise<void>
  onProtected: (question: RemotePendingQuestion, reply: import('@shared/remote-protocol').ProtectedReply) => Promise<void>
}

// 桌面端的“问答坞”：挂在输入框上方、和输入框连成一体
export function ApprovalAndQuestion({ questions, composerTargetId, onChoose, onTarget, onApprove, onAnswer, onProtected }: ApprovalAndQuestionProps): ReactElement | null {
  const [busyId, setBusyId] = useState<string | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [now, setNow] = useState(() => Date.now())

  const lastDeadline = questions.reduce((last, q) => q.deadline > last ? q.deadline : last, 0)
  useEffect(() => {
    const start = Date.now()
    setNow(start)
    if (lastDeadline <= start) return
    const id = window.setInterval(() => {
      const time = Date.now()
      setNow(time)
      if (time >= lastDeadline) window.clearInterval(id)
    }, 1000)
    return () => window.clearInterval(id)
  }, [lastDeadline])

  if (!questions.length) return null

  return (
    <div
      className="t3-banner-surface t3-banner t3-banner--fill ask-dock"
      data-composer-banner-surface="attached"
      data-variant="default"
      data-slot="composer-banner"
      data-composer-banner-width="fill"
      data-ask-dock="true"
      data-testid="remote-ask-dock"
    >
      <div className="ask-dock-list rw-ask-list">
        {questions.map((q) => {
          const busy = busyId === q.id
          const left = q.deadline > 0 ? Math.max(0, Math.ceil((q.deadline - now) / 1000)) : 0
          const run = (fn: () => Promise<void>): void => {
            setBusyId(q.id)
            setErrors((prev) => {
              const n = { ...prev }
              delete n[q.id]
              return n
            })
            void fn()
              .catch((cause: unknown) => {
                setErrors((prev) => ({ ...prev, [q.id]: cause instanceof Error ? cause.message : String(cause) }))
              })
              .finally(() => setBusyId((cur) => (cur === q.id ? null : cur)))
          }
          return isApprovalQuestion(q) ? (
            <ApprovalCard key={q.id} q={q} left={left} busy={busy} error={errors[q.id]} run={run} onApprove={onApprove} />
          ) : (
            <QuestionCard key={JSON.stringify([q.runId, q.id, q.approvalDigest])} q={q} left={left} busy={busy} error={errors[q.id]} run={run} onAnswer={onAnswer} onProtected={onProtected} answersInComposer={composerTargetId === q.id} onChoose={() => onChoose(q.id)} onTarget={onTarget} />
          )
        })}
      </div>
    </div>
  )
}
