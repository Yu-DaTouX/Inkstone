import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { QUESTION_PLAIN_KEY, type QuestionField } from '@shared/question-form'
import type { RemoteAnswer, RemotePendingQuestion } from '@shared/remote-protocol'
import { Input } from '@coss/input'
import { Textarea } from '@coss/textarea'
import { AlertCircle, CheckIcon, ChevronDown, ChevronUp, Clock, MessageSquare, ShieldCheck } from '@icons'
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

// 自由回答和桌面端一样走主输入框：选择题、填空题都算，确认题和表单题不算
export function freeAnswerQuestion(questions: readonly RemotePendingQuestion[]): RemotePendingQuestion | null {
  return questions.find((q) => !q.sensitive && !q.protectedKind && !q.form?.length && q.method !== 'confirm') ?? null
}

// 工作目录只留最后两段，和桌面端审批卡一致
function shortCwd(cwd: string): string {
  const parts = cwd.split(/[\\/]/).filter(Boolean)
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : cwd
}

function clock(sec: number): string {
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`
}

function StructuredForm({
  fields,
  question,
  busy,
  onSubmit,
  onCancel
}: {
  fields: readonly QuestionField[]
  question: string
  busy: boolean
  onSubmit: (json: string) => void
  onCancel: () => void
}): ReactElement {
  const [values, setValues] = useState<Record<string, string | string[]>>(() =>
    Object.fromEntries(fields.map((f) => [f.name, f.kind === 'multi' ? [] : f.kind === 'range' ? String(f.min ?? 0) : '']))
  )
  const [other, setOther] = useState<Record<string, string>>({})
  const form = useRef<HTMLDivElement>(null)
  const [missing, setMissing] = useState<string[]>([])
  const [plain, setPlain] = useState<string[]>([])

  const setVal = (name: string, value: string | string[]): void => {
    setValues((prev) => ({ ...prev, [name]: value }))
    setMissing((prev) => prev.filter((n) => n !== name))
  }

  const handleSubmit = (): void => {
    const data: Record<string, unknown> = {}
    for (const f of fields) {
      const own = other[f.name]?.trim()
      const v = values[f.name]
      if (f.kind === 'multi') data[f.name] = own ? [...(v as string[]), own] : v
      else if (f.kind === 'choice') data[f.name] = own || v
      else if (f.kind === 'number' || f.kind === 'range') data[f.name] = v === '' ? null : Number(v)
      else data[f.name] = v
    }
    const empty = fields
      .filter((f) => {
        if (f.optional) return false
        const v = data[f.name]
        return v === null || v === '' || (Array.isArray(v) && v.length === 0)
      })
      .map((f) => f.name)
    if (empty.length) {
      setMissing(empty)
      requestAnimationFrame(() => form.current?.querySelector('.missing')?.scrollIntoView({ block: 'start' }))
      return
    }
    onSubmit(JSON.stringify(plain.length ? { ...data, [QUESTION_PLAIN_KEY]: plain } : data))
  }

  return (
    <div ref={form} className="v3-qform" data-testid="remote-question-form">
      {fields.map((f) => {
        const v = values[f.name]
        const bad = missing.includes(f.name)
        return (
          <div key={f.name} className={`v3-qfield${bad ? ' missing' : ''}`}>
            {f.label !== question.trim() ? (
              <span className="v3-qfield-label">
                {f.label}
                {f.optional ? <span className="v3-qoptional">选填</span> : null}
              </span>
            ) : null}

            {f.kind === 'choice' || f.kind === 'multi' ? (
              <>
                <div className="v3-qoptions" role="group" aria-label={f.label}>
                  {(f.options ?? []).map((raw) => {
                    const o = typeof raw === 'string' ? { label: raw, description: undefined } : raw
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
                            setOther((prev) => ({ ...prev, [f.name]: '' }))
                            setVal(f.name, on ? '' : o.label)
                          }
                        }}
                      >
                        <span className="v3-qcheck" aria-hidden>{on && f.kind === 'multi' ? <CheckIcon size={10} /> : null}</span>
                        <span className="v3-qoption-label">{o.label}</span>
                        {o.description ? <span className="v3-qoption-desc">{o.description}</span> : null}
                      </button>
                    )
                  })}
                </div>
                <Input
                  className="v3-qother"
                  type="text"
                  aria-label={`${f.label}（自己写）`}
                  placeholder="自己写"
                  disabled={busy}
                  value={other[f.name] ?? ''}
                  onChange={(e) => {
                    const next = e.target.value
                    setOther((prev) => ({ ...prev, [f.name]: next }))
                    if (f.kind === 'choice' && next.trim()) setVal(f.name, '')
                    else setMissing((prev) => prev.filter((n) => n !== f.name))
                  }}
                />
              </>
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
            ) : f.kind === 'secret' && !plain.includes(f.name) ? (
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
                    <Btn size="xs" variant="ghost" disabled={busy} onClick={() => setPlain((prev) => [...prev, f.name])}>
                      这不是密钥
                    </Btn>
                  ) : null}
                </div>
              </div>
            ) : f.kind === 'text' || f.kind === 'secret' ? (
              <Textarea aria-label={f.label} rows={2} placeholder={f.placeholder} disabled={busy} value={v as string} onChange={(e) => setVal(f.name, e.target.value)} />
            ) : (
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
      <div className="ui-card__actions v3-qfoot">
        <div className="ui-card__actions-lead">
          <Btn disabled={busy} onClick={onCancel}>跳过</Btn>
        </div>
        <div className="ui-card__actions-main">
          <Btn variant="primary" disabled={busy} onClick={handleSubmit} data-testid="remote-question-form-submit">提交</Btn>
        </div>
      </div>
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
  const title = q.title || '需要你批准'
  const detail = approval?.detail ?? (approval ? '' : q.message)
  return (
    <div role="alertdialog" aria-label={title} className="ui-card ui-card--pad-md v3-approval" data-kind={approval?.kind ?? 'command'} data-testid="remote-approval-card">
      <div className="ui-card__head v3-approval-head">
        <CardStatus tone="ask" icon={<ShieldCheck size={14} />}>等你确认</CardStatus>
        <span className="ui-card__title v3-approval-title">{title}</span>
        {left > 0 ? (
          <span className="ui-card__meta">
            <span className="v3-approval-wait" title="到时间没处理，这次请求会超时">
              <Clock size={12} />
              <span className="ui-num">{clock(left)} 后超时</span>
            </span>
          </span>
        ) : null}
      </div>
      <div className="ui-card__body v3-approval-body">
        {approval?.reasons?.length ? (
          <ul className="v3-approval-reasons" aria-label="为什么需要确认">
            {approval.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        ) : null}
        {approval?.cwd ? (
          <div className="v3-approval-cwd" title={approval.cwd}>工作目录：{shortCwd(approval.cwd)}</div>
        ) : null}
        {detail ? (
          <pre className="ui-card__code v3-approval-detail" title={detail}>{detail}</pre>
        ) : null}
      </div>
      <div className="ui-card__actions v3-approval-foot">
        <div className="ui-card__actions-lead">
          <Btn disabled={busy} onClick={() => run(() => onApprove(q, false))} data-testid="remote-approval-deny">拒绝</Btn>
        </div>
        <div className="ui-card__actions-main">
          {approval?.sessionGrant ? (
            <Btn disabled={busy} onClick={() => run(() => onApprove(q, true, 'session'))} data-testid="remote-approval-allow-session">
              在此会话中允许
            </Btn>
          ) : null}
          <Btn variant="primary" disabled={busy} onClick={() => run(() => onApprove(q, true))} data-testid="remote-approval-allow-once">
            允许这一次
            <kbd className="ui-kbd v3-approval-kbd">Ctrl ↵</kbd>
          </Btn>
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
  answersInComposer
}: {
  q: RemotePendingQuestion
  left: number
  busy: boolean
  error?: string
  run: (fn: () => Promise<void>) => void
  onAnswer: ApprovalAndQuestionProps['onAnswer']
  onProtected: ApprovalAndQuestionProps['onProtected']
  answersInComposer: boolean
}): ReactElement {
  const [collapsed, setCollapsed] = useState(false)
  const title = q.title || 'Agent 提问'
  const secret = useRef<HTMLInputElement>(null)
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
        fields={q.form}
        question={q.message || q.title}
        busy={busy}
        onSubmit={(json) => run(() => q.protectedKind === 'input'
          ? onProtected(q, { kind: 'input', value: json })
          : onAnswer(q.id, { value: json }))}
        onCancel={() => run(() => onAnswer(q.id, { cancelled: true }))}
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
            <span className="v3-qoption-t">{opt}</span>
            <kbd aria-hidden="true" className="ui-kbd v3-qoption-n">{i + 1}</kbd>
          </button>
        ))}
      </div>
    )
  }
  return (
    <div role="alertdialog" aria-label={title} className="ui-card ui-card--pad-none v3-qcard" data-testid="remote-question-card">
      <div className="ui-card__head v3-qhead">
        <CardStatus tone="ask" icon={q.method === 'confirm' ? <AlertCircle size={14} /> : <MessageSquare size={14} />}>等你回答</CardStatus>
        <span className="ui-card__title v3-qtitle">{title}</span>
        <span className="ui-card__meta">
          {left > 0 ? (
            <span className="v3-approval-wait">
              <Clock size={12} />
              <span className="ui-num">{clock(left)}</span>
            </span>
          ) : null}
          {(!q.form?.length || (q.sensitive && !q.protectedKind)) && q.method !== 'confirm' ? (
            <Btn variant="ghost" size="xs" disabled={busy} onClick={() => run(() => onAnswer(q.id, { cancelled: true }))}>跳过</Btn>
          ) : null}
        </span>
        <span className="ui-card__control">
          <Btn variant="ghost" size="sm" icon aria-label={collapsed ? '展开问题面板' : '收起问题面板'} aria-expanded={!collapsed} onClick={() => setCollapsed((v) => !v)}>
            {collapsed ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </Btn>
        </span>
      </div>
      <div className="v3-qbody" hidden={collapsed}>
        {q.message ? <div className="v3-qmsg">{q.message}</div> : null}
        {body}
        {answersInComposer ? <span className="v3-qoption-desc rw-answer-below">{q.options?.length ? '都不合适就在下方输入框写' : '在下方输入框回答'}</span> : null}
        <ErrorLine text={error} />
      </div>
    </div>
  )
}

interface ApprovalAndQuestionProps {
  questions: readonly RemotePendingQuestion[]
  onApprove: (question: RemotePendingQuestion, confirmed: boolean, scope?: 'session') => Promise<void>
  onAnswer: (questionId: string, answer: RemoteAnswer) => Promise<void>
  onProtected: (question: RemotePendingQuestion, reply: import('@shared/remote-protocol').ProtectedReply) => Promise<void>
}

// 桌面端的“问答坞”：挂在输入框上方、和输入框连成一体
export function ApprovalAndQuestion({ questions, onApprove, onAnswer, onProtected }: ApprovalAndQuestionProps): ReactElement | null {
  const [busyId, setBusyId] = useState<string | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!questions.length) return undefined
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [questions.length])

  if (!questions.length) return null
  const composerTarget = freeAnswerQuestion(questions)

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
            <QuestionCard key={JSON.stringify([q.runId, q.id, q.approvalDigest])} q={q} left={left} busy={busy} error={errors[q.id]} run={run} onAnswer={onAnswer} onProtected={onProtected} answersInComposer={composerTarget?.id === q.id} />
          )
        })}
      </div>
    </div>
  )
}
