import { useEffect, useState, type ReactElement } from 'react'
import { QUESTION_PLAIN_KEY, type QuestionField } from '@shared/question-form'
import type { RemoteAnswer, RemotePendingQuestion } from '@shared/remote-protocol'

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
  const [missing, setMissing] = useState<string[]>([])
  const [plain, setPlain] = useState<string[]>([])

  const setVal = (name: string, value: string | string[] | ((prev: string | string[]) => string | string[])): void => {
    setValues((prev) => ({ ...prev, [name]: typeof value === 'function' ? value(prev[name]) : value }))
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
    const empty = fields.filter((f) => {
      if (f.optional) return false
      const v = data[f.name]
      return v === null || v === '' || (Array.isArray(v) && v.length === 0)
    }).map((f) => f.name)
    if (empty.length) {
      setMissing(empty)
      return
    }
    onSubmit(JSON.stringify(plain.length ? { ...data, [QUESTION_PLAIN_KEY]: plain } : data))
  }

  return (
    <div className="v3w-qform" data-testid="remote-question-form">
      {fields.map((f) => {
        const v = values[f.name]
        const bad = missing.includes(f.name)
        return (
          <div key={f.name} className={`v3w-qfield${bad ? ' missing' : ''}`}>
            {f.label !== question.trim() ? (
              <div className="v3w-qfield-label">
                <span>{f.label}</span>
                {f.optional ? <span className="v3w-muted">（选填）</span> : null}
              </div>
            ) : null}

            {f.kind === 'choice' || f.kind === 'multi' ? (
              <>
                <div className="v3w-qoptions">
                  {(f.options ?? []).map((raw) => {
                    const o = typeof raw === 'string' ? { label: raw, description: undefined } : raw
                    const on = f.kind === 'multi' ? (v as string[]).includes(o.label) : v === o.label
                    return (
                      <button
                        key={o.label}
                        type="button"
                        className={`v3w-qoption${on ? ' on' : ''}`}
                        disabled={busy}
                        onClick={() => {
                          if (f.kind === 'multi') {
                            setVal(f.name, (prev) => {
                              const arr = Array.isArray(prev) ? prev : []
                              return arr.includes(o.label) ? arr.filter((x) => x !== o.label) : [...arr, o.label]
                            })
                          } else {
                            setOther((prev) => ({ ...prev, [f.name]: '' }))
                            setVal(f.name, (prev) => (prev === o.label ? '' : o.label))
                          }
                        }}
                      >
                        <span className="v3w-qoption-label">{on && f.kind === 'multi' ? '✓ ' : ''}{o.label}</span>
                        {o.description ? <span className="v3w-muted">{o.description}</span> : null}
                      </button>
                    )
                  })}
                </div>
                <input
                  className="v3w-input"
                  type="text"
                  placeholder="其他回答（可选）…"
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
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <input
                  type="range"
                  min={f.min ?? 0}
                  max={f.max ?? 100}
                  step={f.step ?? 1}
                  disabled={busy}
                  value={Number(v)}
                  onChange={(e) => setVal(f.name, e.target.value)}
                  style={{ flex: 1 }}
                />
                <span style={{ fontVariantNumeric: 'tabular-nums', minWidth: 36, textAlign: 'right', fontSize: 12.5 }}>{v}</span>
              </div>
            ) : f.kind === 'number' ? (
              <input
                className="v3w-input"
                type="number"
                min={f.min}
                max={f.max}
                step={f.step}
                placeholder={f.placeholder || ''}
                disabled={busy}
                value={v as string}
                onChange={(e) => setVal(f.name, e.target.value)}
              />
            ) : f.kind === 'date' ? (
              <input
                className="v3w-input"
                type="date"
                disabled={busy}
                value={v as string}
                onChange={(e) => setVal(f.name, e.target.value)}
              />
            ) : f.kind === 'secret' && !plain.includes(f.name) ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <input
                  className="v3w-input"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={f.placeholder || '输入密钥或密码…'}
                  disabled={busy}
                  value={v as string}
                  onChange={(e) => setVal(f.name, e.target.value)}
                  data-testid="remote-question-secret"
                />
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <span className="v3w-muted">仅驻电脑进程内存，不写入聊天记录</span>
                  {f.detected ? (
                    <button type="button" className="v3w-muted" style={{ textDecoration: 'underline' }} disabled={busy} onClick={() => setPlain((prev) => [...prev, f.name])}>
                      这不是密钥
                    </button>
                  ) : null}
                </div>
              </div>
            ) : (
              <input
                className="v3w-input"
                type="text"
                placeholder={f.placeholder || '输入回答…'}
                disabled={busy}
                value={v as string}
                onChange={(e) => setVal(f.name, e.target.value)}
              />
            )}

            {bad ? <div style={{ color: 'var(--fail-t)', fontSize: 11.5 }}>请填写或选择此项</div> : null}
          </div>
        )
      })}
      <div className="v3w-ask-actions">
        <button type="button" className="v3w-btn primary sm" disabled={busy} onClick={handleSubmit} data-testid="remote-question-form-submit">
          提交回答
        </button>
        <button type="button" className="v3w-btn sm" disabled={busy} onClick={onCancel}>
          跳过 / 关闭
        </button>
      </div>
    </div>
  )
}

interface ApprovalAndQuestionProps {
  questions: readonly RemotePendingQuestion[]
  onApprove: (question: RemotePendingQuestion, confirmed: boolean, scope?: 'session') => Promise<void>
  onAnswer: (questionId: string, answer: RemoteAnswer) => Promise<void>
}

export function ApprovalAndQuestion({ questions, onApprove, onAnswer }: ApprovalAndQuestionProps): ReactElement | null {
  const [busyId, setBusyId] = useState<string | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [inputs, setInputs] = useState<Record<string, string>>({})
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!questions.length) return undefined
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [questions.length])

  if (!questions.length) return null

  return (
    <div className="v3w-ask-dock" data-testid="remote-ask-dock">
      {questions.map((q) => {
        const busy = busyId === q.id
        const leftSec = q.deadline > 0 ? Math.max(0, Math.ceil((q.deadline - now) / 1000)) : 0
        const isApproval = q.sensitive === true && q.method === 'confirm'
        const approval = isApproval ? parseApprovalMessage(q.message) : null
        const err = errors[q.id]

        const run = async (fn: () => Promise<void>): Promise<void> => {
          setBusyId(q.id)
          setErrors((prev) => { const n = { ...prev }; delete n[q.id]; return n })
          try {
            await fn()
          } catch (cause) {
            setErrors((prev) => ({ ...prev, [q.id]: cause instanceof Error ? cause.message : String(cause) }))
          } finally {
            setBusyId((cur) => (cur === q.id ? null : cur))
          }
        }

        return (
          <div key={q.id} className="v3w-ask-card" data-testid={isApproval ? 'remote-approval-card' : 'remote-question-card'}>
            <div className="v3w-ask-title">
              <span>{q.title || (isApproval ? '等待危险操作审批' : 'Agent 提问')}</span>
              {leftSec > 0 ? <span className="v3w-muted">{leftSec}s</span> : null}
            </div>

            {isApproval ? (
              <>
                {approval ? (
                  <>
                    {approval.tool ? <div className="v3w-muted">{approval.tool}{approval.cwd ? ` · ${approval.cwd}` : ''}</div> : null}
                    {approval.detail ? <div className="v3w-ask-detail">{approval.detail}</div> : null}
                    {approval.reasons?.length ? <div className="v3w-muted">{approval.reasons.join('；')}</div> : null}
                  </>
                ) : q.message ? (
                  <div className="v3w-ask-detail">{q.message}</div>
                ) : null}
                <div className="v3w-ask-actions">
                  <button type="button" className="v3w-btn primary sm" disabled={busy} onClick={() => void run(() => onApprove(q, true))} data-testid="remote-approval-allow-once">
                    允许这一次
                  </button>
                  {approval?.sessionGrant ? (
                    <button type="button" className="v3w-btn sm" disabled={busy} onClick={() => void run(() => onApprove(q, true, 'session'))} data-testid="remote-approval-allow-session">
                      本会话允许
                    </button>
                  ) : null}
                  <button type="button" className="v3w-btn danger sm" disabled={busy} onClick={() => void run(() => onApprove(q, false))} data-testid="remote-approval-deny">
                    拒绝
                  </button>
                </div>
              </>
            ) : q.form?.length ? (
              <>
                {q.message ? <div className="v3w-muted" style={{ whiteSpace: 'pre-wrap' }}>{q.message}</div> : null}
                <StructuredForm
                  fields={q.form}
                  question={q.message || q.title}
                  busy={busy}
                  onSubmit={(json) => void run(() => onAnswer(q.id, { value: json }))}
                  onCancel={() => void run(() => onAnswer(q.id, { cancelled: true }))}
                />
              </>
            ) : (
              <>
                {q.message ? <div className="v3w-muted" style={{ whiteSpace: 'pre-wrap' }}>{q.message}</div> : null}
                {q.options?.length ? (
                  <div className="v3w-ask-actions">
                    {q.options.map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        className="v3w-btn sm"
                        disabled={busy}
                        onClick={() => void run(() => onAnswer(q.id, { value: opt }))}
                      >
                        {opt}
                      </button>
                    ))}
                  </div>
                ) : null}
                {q.method === 'confirm' ? (
                  <div className="v3w-ask-actions">
                    <button type="button" className="v3w-btn primary sm" disabled={busy} onClick={() => void run(() => onAnswer(q.id, { confirmed: true }))}>
                      确认
                    </button>
                    <button type="button" className="v3w-btn danger sm" disabled={busy} onClick={() => void run(() => onAnswer(q.id, { confirmed: false }))}>
                      取消
                    </button>
                  </div>
                ) : q.method === 'editor' ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <textarea
                      className="v3w-input"
                      style={{ height: 76, padding: '6px 10px', resize: 'vertical' }}
                      placeholder={q.placeholder || '输入回复内容…'}
                      value={inputs[q.id] ?? ''}
                      onChange={(e) => setInputs((prev) => ({ ...prev, [q.id]: e.target.value }))}
                    />
                    <div className="v3w-ask-actions">
                      <button type="button" className="v3w-btn primary sm" disabled={busy || !(inputs[q.id] ?? '').trim()} onClick={() => void run(() => onAnswer(q.id, { value: (inputs[q.id] ?? '').trim() }))}>
                        发送
                      </button>
                      <button type="button" className="v3w-btn sm" disabled={busy} onClick={() => void run(() => onAnswer(q.id, { cancelled: true }))}>
                        关闭
                      </button>
                    </div>
                  </div>
                ) : (
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="v3w-input"
                      type="text"
                      placeholder={q.placeholder || '输入回复…'}
                      value={inputs[q.id] ?? ''}
                      onChange={(e) => setInputs((prev) => ({ ...prev, [q.id]: e.target.value }))}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && (inputs[q.id] ?? '').trim()) {
                          void run(() => onAnswer(q.id, { value: (inputs[q.id] ?? '').trim() }))
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="v3w-btn primary sm"
                      disabled={busy || !(inputs[q.id] ?? '').trim()}
                      onClick={() => void run(() => onAnswer(q.id, { value: (inputs[q.id] ?? '').trim() }))}
                    >
                      发送
                    </button>
                    <button
                      type="button"
                      className="v3w-btn sm"
                      disabled={busy}
                      onClick={() => void run(() => onAnswer(q.id, { cancelled: true }))}
                    >
                      关闭
                    </button>
                  </div>
                )}
              </>
            )}

            {err ? <div className="v3w-msg-error" data-testid="remote-ask-error">{err}</div> : null}
          </div>
        )
      })}
    </div>
  )
}
