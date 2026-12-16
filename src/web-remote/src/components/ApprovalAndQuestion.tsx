import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { QUESTION_PLAIN_KEY, type QuestionField } from '@shared/question-form'
import type { RemoteAnswer, RemotePendingQuestion } from '@shared/remote-protocol'
import { Button } from '@coss/button'
import { cn } from '@coss/cn'
import { Input } from '@coss/input'
import { Textarea } from '@coss/textarea'
import { ArrowUp, Check, MessageCircleQuestion, ShieldAlert, TriangleAlert } from '@icons'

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

// 手机上按钮高一些，桌面宽度回到 coss 默认
const ACTION = 'h-10 sm:h-8'

function Actions({ children }: { children: ReactNode }): ReactElement {
  return <div className="grid grid-cols-2 gap-2">{children}</div>
}

// 倒计时画成一圈逐渐收短的环，数字只是辅助
function CountdownRing({ left, total }: { left: number; total: number }): ReactElement {
  const r = 15
  const c = 2 * Math.PI * r
  const ratio = total > 0 ? Math.max(0, Math.min(1, left / total)) : 0
  const urgent = left <= 10
  return (
    <span className="relative flex size-9 shrink-0 items-center justify-center" role="timer" aria-label={`剩余 ${left} 秒`}>
      <svg viewBox="0 0 36 36" className="absolute inset-0 -rotate-90">
        <circle cx="18" cy="18" r={r} fill="none" stroke="var(--line)" strokeWidth="2.5" />
        <circle
          cx="18"
          cy="18"
          r={r}
          fill="none"
          stroke={urgent ? 'var(--fail)' : 'var(--ask)'}
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - ratio)}
          className="transition-[stroke-dashoffset] duration-1000 ease-linear"
        />
      </svg>
      <span className={cn('text-[11px] font-medium tabular-nums', urgent ? 'text-(--fail-t)' : 'text-(--fg2)')}>{left}</span>
    </span>
  )
}

function OptionRow({
  label,
  description,
  multi,
  on,
  disabled,
  onClick
}: {
  label: string
  description?: string
  multi: boolean
  on: boolean
  disabled: boolean
  onClick: () => void
}): ReactElement {
  return (
    <button
      type="button"
      role={multi ? 'checkbox' : 'radio'}
      aria-checked={on}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'flex min-h-11 w-full items-center gap-3 rounded-xl border px-3 py-2 text-left transition-colors sm:min-h-9',
        on ? 'border-(--accent) bg-(--accent)/8' : 'bg-(--surface) hover:bg-(--hover)'
      )}
    >
      <span
        className={cn(
          'flex size-4.5 shrink-0 items-center justify-center border transition-colors',
          multi ? 'rounded-[5px]' : 'rounded-full',
          on ? 'border-(--accent) bg-(--accent) text-white' : 'border-(--line2)'
        )}
        aria-hidden
      >
        {on ? multi ? <Check className="size-3" /> : <span className="size-1.5 rounded-full bg-white" /> : null}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-[15px] font-medium text-(--fg) sm:text-sm">{label}</span>
        {description ? <span className="truncate text-xs text-(--fg3)">{description}</span> : null}
      </span>
    </button>
  )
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
    <div className="flex flex-col gap-4" data-testid="remote-question-form">
      {fields.map((f) => {
        const v = values[f.name]
        const bad = missing.includes(f.name)
        return (
          <div key={f.name} className="flex flex-col gap-2">
            {f.label !== question.trim() ? (
              <div className="flex items-baseline gap-1.5 text-sm font-medium text-(--fg)">
                <span>{f.label}</span>
                {f.optional ? <span className="text-xs font-normal text-(--fg3)">选填</span> : null}
              </div>
            ) : null}

            {f.kind === 'choice' || f.kind === 'multi' ? (
              <>
                <div className="flex flex-col gap-2" role={f.kind === 'multi' ? 'group' : 'radiogroup'} aria-label={f.label}>
                  {(f.options ?? []).map((raw) => {
                    const o = typeof raw === 'string' ? { label: raw, description: undefined } : raw
                    const multi = f.kind === 'multi'
                    const on = multi ? (v as string[]).includes(o.label) : v === o.label
                    return (
                      <OptionRow
                        key={o.label}
                        label={o.label}
                        description={o.description}
                        multi={multi}
                        on={on}
                        disabled={busy}
                        onClick={() => {
                          if (multi) {
                            setVal(f.name, (prev) => {
                              const arr = Array.isArray(prev) ? prev : []
                              return arr.includes(o.label) ? arr.filter((x) => x !== o.label) : [...arr, o.label]
                            })
                          } else {
                            setOther((prev) => ({ ...prev, [f.name]: '' }))
                            setVal(f.name, (prev) => (prev === o.label ? '' : o.label))
                          }
                        }}
                      />
                    )
                  })}
                </div>
                <Input
                  type="text"
                  placeholder="其他回答（可选）"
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
              <div className="flex items-center gap-3">
                <input
                  type="range"
                  className="h-6 flex-1 accent-(--accent)"
                  min={f.min ?? 0}
                  max={f.max ?? 100}
                  step={f.step ?? 1}
                  disabled={busy}
                  value={Number(v)}
                  onChange={(e) => setVal(f.name, e.target.value)}
                />
                <span className="min-w-9 text-right text-sm tabular-nums">{v}</span>
              </div>
            ) : f.kind === 'number' ? (
              <Input
                type="number"
                inputMode="decimal"
                min={f.min}
                max={f.max}
                step={f.step}
                placeholder={f.placeholder || ''}
                disabled={busy}
                value={v as string}
                onChange={(e) => setVal(f.name, e.target.value)}
              />
            ) : f.kind === 'date' ? (
              <Input type="date" disabled={busy} value={v as string} onChange={(e) => setVal(f.name, e.target.value)} />
            ) : f.kind === 'secret' && !plain.includes(f.name) ? (
              <div className="flex flex-col gap-1.5">
                <Input
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={f.placeholder || '输入密钥或密码…'}
                  disabled={busy}
                  value={v as string}
                  onChange={(e) => setVal(f.name, e.target.value)}
                  data-testid="remote-question-secret"
                />
                <div className="flex items-center justify-between gap-2 text-xs text-(--fg3)">
                  <span>只留在电脑进程内存，不进聊天记录</span>
                  {f.detected ? (
                    <button type="button" className="underline underline-offset-2" disabled={busy} onClick={() => setPlain((prev) => [...prev, f.name])}>
                      这不是密钥
                    </button>
                  ) : null}
                </div>
              </div>
            ) : (
              <Input
                type="text"
                placeholder={f.placeholder || '输入回答…'}
                disabled={busy}
                value={v as string}
                onChange={(e) => setVal(f.name, e.target.value)}
              />
            )}

            {bad ? <div className="text-xs text-(--fail-t)">请填写或选择此项</div> : null}
          </div>
        )
      })}
      <Actions>
        <Button variant="outline" className={ACTION} disabled={busy} onClick={onCancel}>
          跳过
        </Button>
        <Button className={ACTION} disabled={busy} onClick={handleSubmit} data-testid="remote-question-form-submit">
          提交
        </Button>
      </Actions>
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
  // 第一次看到某个提问的时间，用来算倒计时环的总长
  const firstSeen = useRef(new Map<string, number>())

  useEffect(() => {
    if (!questions.length) return undefined
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [questions.length])

  if (!questions.length) return null

  return (
    <div className="shrink-0 px-1 pt-2 sm:px-3" data-testid="remote-ask-dock">
      <div className="mx-auto flex max-h-[55dvh] w-full max-w-[756px] flex-col gap-2 overflow-y-auto overscroll-contain px-2 pb-1">
        {questions.map((q) => {
          const busy = busyId === q.id
          if (!firstSeen.current.has(q.id)) firstSeen.current.set(q.id, now)
          const totalSec = q.deadline > 0 ? Math.max(1, Math.ceil((q.deadline - firstSeen.current.get(q.id)!) / 1000)) : 0
          const leftSec = q.deadline > 0 ? Math.max(0, Math.ceil((q.deadline - now) / 1000)) : 0
          const isApproval = q.sensitive === true && q.method === 'confirm'
          const approval = isApproval ? parseApprovalMessage(q.message) : null
          const err = errors[q.id]
          const reply = (inputs[q.id] ?? '').trim()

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
            <div
              key={q.id}
              className={cn(
                'flex flex-col gap-3 rounded-2xl border bg-(--surface) p-4 shadow-e2 motion-safe:animate-[v3w-ask-in_var(--dur-base)_var(--ease)]',
                isApproval && 'border-warning/40'
              )}
              data-testid={isApproval ? 'remote-approval-card' : 'remote-question-card'}
            >
              <div className="flex items-center gap-3">
                <span
                  className={cn(
                    'flex size-9 shrink-0 items-center justify-center rounded-full',
                    isApproval ? 'bg-(--ask-bg) text-(--ask-t)' : 'bg-(--accent)/10 text-(--accent-t)'
                  )}
                  aria-hidden
                >
                  {isApproval ? <ShieldAlert className="size-4.5" /> : <MessageCircleQuestion className="size-4.5" />}
                </span>
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[15px] font-semibold text-(--fg) sm:text-sm">{q.title || (isApproval ? '需要你批准' : 'Agent 提问')}</span>
                  {isApproval && approval?.tool ? (
                    <span className="truncate text-xs text-(--fg3)">
                      {approval.tool}
                      {approval.cwd ? ` · ${approval.cwd}` : ''}
                    </span>
                  ) : null}
                </div>
                {leftSec > 0 ? <CountdownRing left={leftSec} total={totalSec} /> : null}
              </div>

              {isApproval ? (
                <>
                  {approval?.detail || (!approval && q.message) ? (
                    <div className="max-h-40 overflow-auto rounded-lg bg-(--sunken) px-3 py-2 font-mono text-[13px] leading-relaxed whitespace-pre-wrap break-all text-(--fg)">
                      {approval?.detail ?? q.message}
                    </div>
                  ) : null}
                  {approval?.reasons?.length ? (
                    <div className="flex flex-col gap-1">
                      {approval.reasons.map((reason) => (
                        <div key={reason} className="flex items-center gap-1.5 text-xs text-(--ask-t)">
                          <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
                          <span className="line-clamp-2">{reason}</span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                  <Actions>
                    <Button variant="destructive-outline" className={ACTION} disabled={busy} onClick={() => void run(() => onApprove(q, false))} data-testid="remote-approval-deny">
                      拒绝
                    </Button>
                    <Button className={ACTION} disabled={busy} onClick={() => void run(() => onApprove(q, true))} data-testid="remote-approval-allow-once">
                      允许这一次
                    </Button>
                    {approval?.sessionGrant ? (
                      <Button
                        variant="ghost"
                        className={cn(ACTION, 'col-span-2 text-(--fg2)')}
                        disabled={busy}
                        onClick={() => void run(() => onApprove(q, true, 'session'))}
                        data-testid="remote-approval-allow-session"
                      >
                        本会话都允许
                      </Button>
                    ) : null}
                  </Actions>
                </>
              ) : q.form?.length ? (
                <>
                  {q.message ? <div className="text-sm whitespace-pre-wrap text-(--fg2)">{q.message}</div> : null}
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
                  {q.message ? <div className="text-sm whitespace-pre-wrap text-(--fg2)">{q.message}</div> : null}
                  {q.options?.length ? (
                    <div className="flex flex-col gap-2">
                      {q.options.map((opt) => (
                        <Button
                          key={opt}
                          variant="outline"
                          className="h-auto min-h-11 justify-start rounded-xl py-2 text-left whitespace-normal sm:min-h-9"
                          disabled={busy}
                          onClick={() => void run(() => onAnswer(q.id, { value: opt }))}
                        >
                          <span className="line-clamp-2">{opt}</span>
                        </Button>
                      ))}
                    </div>
                  ) : null}
                  {q.method === 'confirm' ? (
                    <Actions>
                      <Button variant="outline" className={ACTION} disabled={busy} onClick={() => void run(() => onAnswer(q.id, { confirmed: false }))}>
                        取消
                      </Button>
                      <Button className={ACTION} disabled={busy} onClick={() => void run(() => onAnswer(q.id, { confirmed: true }))}>
                        确认
                      </Button>
                    </Actions>
                  ) : q.options?.length && q.method !== 'editor' ? (
                    // 有选项时自由回答退到次要位置：一行输入加发送图标，底下一个轻量的跳过
                    <>
                      <div className="flex items-center gap-2">
                        <Input
                          type="text"
                          placeholder={q.placeholder || '其他回答'}
                          value={inputs[q.id] ?? ''}
                          onChange={(e) => setInputs((prev) => ({ ...prev, [q.id]: e.target.value }))}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.nativeEvent.isComposing && reply) void run(() => onAnswer(q.id, { value: reply }))
                          }}
                        />
                        <Button
                          size="icon-sm"
                          className="size-10 shrink-0 rounded-full before:rounded-full sm:size-8"
                          aria-label="发送"
                          disabled={busy || !reply}
                          onClick={() => void run(() => onAnswer(q.id, { value: reply }))}
                        >
                          <ArrowUp />
                        </Button>
                      </div>
                      <Button variant="ghost" className={cn(ACTION, 'text-(--fg2)')} disabled={busy} onClick={() => void run(() => onAnswer(q.id, { cancelled: true }))}>
                        跳过
                      </Button>
                    </>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {q.method === 'editor' ? (
                        <Textarea
                          className="min-h-24"
                          placeholder={q.placeholder || '输入回复内容…'}
                          value={inputs[q.id] ?? ''}
                          onChange={(e) => setInputs((prev) => ({ ...prev, [q.id]: e.target.value }))}
                        />
                      ) : (
                        <Input
                          type="text"
                          placeholder={q.placeholder || '输入回复…'}
                          value={inputs[q.id] ?? ''}
                          onChange={(e) => setInputs((prev) => ({ ...prev, [q.id]: e.target.value }))}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.nativeEvent.isComposing && reply) void run(() => onAnswer(q.id, { value: reply }))
                          }}
                        />
                      )}
                      <Actions>
                        <Button variant="outline" className={ACTION} disabled={busy} onClick={() => void run(() => onAnswer(q.id, { cancelled: true }))}>
                          关闭
                        </Button>
                        <Button className={ACTION} disabled={busy || !reply} onClick={() => void run(() => onAnswer(q.id, { value: reply }))}>
                          发送
                        </Button>
                      </Actions>
                    </div>
                  )}
                </>
              )}

              {err ? (
                <div className="rounded-lg bg-(--fail-bg) px-3 py-2 text-sm text-(--fail-t)" data-testid="remote-ask-error">
                  {err}
                </div>
              ) : null}
            </div>
          )
        })}
      </div>
    </div>
  )
}
