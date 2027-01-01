import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'
import type { RemoteArtifact, RemoteModel, RemoteSessionChanges } from '@shared/remote-protocol'
import { AlertCircle, ArrowDown, Ban, Bot, Brain, Check, ChevronRight, Code, Eye, FileText, FolderOpen, Globe, ListTree, PencilLine, Search, Terminal, Wrench, X } from '@icons'
import type { HistoryMessage, HistoryToolCall, RemoteClient } from '../api/client'
import { MarkdownView } from './MarkdownView'
import { DiffCounts } from './PatchSheet'
import { ReplyInk } from './Suggestions'
import type { SuggestionInk } from '@shared/suggestion-ink'
import { assistantRows, lastDoneTurn, modelLabel } from './message-turns'
import { BrandMark, Btn, CardStatus, Chevron, CopyButton, Shimmer, TermSpinner, formatClock, formatDuration } from './DesktopUi'
import { CATEGORY_GROUP, callCopyVars, specialGroup, type LiveActivityKind } from '@shared/live-activity'
import { GROUP_ANIMATION } from '@shared/pixel-animations'
import { copyUsesClock, renderCopy, rotateCopy, STATUS_COPY_ROTATE_MS, type RotationState, type StatusCopyGroup, type StatusCopyVars } from '@shared/status-copy'
import { earlierRange, laterRange, windowOf, windowRange, type MessageWindow } from './message-window'

function RemoteImageThumb({
  client,
  sessionId,
  messageId,
  index,
  onOpen
}: {
  client: RemoteClient
  sessionId: string
  messageId: string
  index: number
  onOpen: (url: string) => void
}): ReactElement {
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    void client.fetchImageDataUrl(sessionId, messageId, index).then(
      (url) => { if (!cancelled) setSrc(url) },
      () => { if (!cancelled) setFailed(true) }
    )
    return () => { cancelled = true }
  }, [client, sessionId, messageId, index])

  if (failed) return <span className="v3-step-note">图片加载失败</span>
  if (!src) return <span className="rw-thumb" data-loading="" />
  return <button type="button" aria-label={`打开图片 ${index + 1}`} onClick={() => onOpen(src)}>
    <img className="rw-thumb" src={src} alt="" />
  </button>
}

// ---------- 步骤：分类、动词、目标，文案照桌面端 features/session/text.ts ----------

type Category = 'command' | 'read' | 'edit' | 'create' | 'search' | 'list' | 'web' | 'agent' | 'todo' | 'other'

function categoryOf(name: string): Category {
  const n = name.toLowerCase()
  if (n === 'bash' || n === 'shell' || n.includes('command') || n === 'exec') return 'command'
  if (n === 'read' || n === 'read_file' || n === 'view') return 'read'
  if (n === 'edit' || n === 'multiedit' || n === 'multi_edit' || n === 'apply_patch' || n === 'str_replace') return 'edit'
  if (n === 'write' || n === 'write_file' || n === 'create') return 'create'
  if (n === 'grep' || n === 'glob' || n === 'find' || n === 'search') return 'search'
  if (n === 'ls' || n === 'list' || n === 'list_dir') return 'list'
  if (n.startsWith('web') || n === 'fetch') return 'web'
  if (n === 'task' || n === 'agent' || n.includes('subagent')) return 'agent'
  if (n.includes('todo')) return 'todo'
  return 'other'
}

const VERBS: Record<Category, [done: string, running: string, failed: string]> = {
  command: ['运行', '正在运行', '运行失败'],
  read: ['读取', '正在读取', '读取失败'],
  edit: ['编辑', '正在编辑', '编辑失败'],
  create: ['新建', '正在写入', '写入失败'],
  search: ['搜索', '正在搜索', '搜索失败'],
  list: ['列出', '正在列出', '列出失败'],
  web: ['联网搜索', '正在联网搜索', '联网搜索失败'],
  agent: ['子 Agent', '子 Agent', '子 Agent'],
  todo: ['更新待办', '更新待办', '更新待办'],
  other: ['', '', '']
}

function ICON({ category }: { category: Category }): ReactElement {
  const size = 13
  switch (category) {
    case 'command': return <Terminal size={size} />
    case 'read': return <Eye size={size} />
    case 'edit':
    case 'create': return <PencilLine size={size} />
    case 'search': return <Search size={size} />
    case 'list': return <FolderOpen size={size} />
    case 'web': return <Globe size={size} />
    case 'agent': return <Bot size={size} />
    case 'todo': return <ListTree size={size} />
    default: return <Wrench size={size} />
  }
}

function pickArg(call: HistoryToolCall, keys: readonly string[]): string {
  const args = call.args
  if (!args || typeof args !== 'object') return ''
  for (const k of keys) {
    const v = args[k]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return ''
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

function stepTarget(call: HistoryToolCall, category: Category): { text: string; code: boolean } {
  if (category === 'command') {
    const cmd = pickArg(call, ['command', 'cmd']) || call.summary?.trim() || ''
    return { text: cmd.replace(/\s+/g, ' '), code: true }
  }
  if (category === 'read' || category === 'edit' || category === 'create') {
    const path = pickArg(call, ['path', 'file_path', 'filePath', 'file'])
    return { text: path ? baseName(path) : call.summary?.trim() || '', code: false }
  }
  if (category === 'search' || category === 'list') {
    return { text: pickArg(call, ['pattern', 'query', 'path']) || call.summary?.trim() || '', code: true }
  }
  if (category === 'web') return { text: pickArg(call, ['query', 'url']) || call.summary?.trim() || '', code: false }
  return { text: call.summary?.trim() || pickArg(call, ['description', 'prompt', 'query']), code: false }
}

type CallState = 'running' | 'ok' | 'error' | 'denied' | 'cancelled'

function callState(call: HistoryToolCall): CallState {
  if (call.cancelled) return 'cancelled'
  if (call.denied) return 'denied'
  if (call.status === 'running' || call.status === 'pending') return 'running'
  if (call.status === 'error') return 'error'
  return 'ok'
}

const SUMMARY_UNITS: Array<[Category, (n: number) => string]> = [
  ['command', (n) => `运行 ${n} 条命令`],
  ['read', (n) => `读取 ${n} 个文件`],
  ['edit', (n) => `编辑 ${n} 个文件`],
  ['create', (n) => `新建 ${n} 个文件`],
  ['search', (n) => `搜索 ${n} 次`],
  ['list', (n) => `列出 ${n} 次`],
  ['web', (n) => `联网搜索 ${n} 次`],
  ['agent', (n) => `派出 ${n} 个子 Agent`],
  ['todo', () => '更新待办']
]

function processSummary(calls: readonly HistoryToolCall[], thinking: boolean): string {
  const counts = new Map<Category, number>()
  const others = new Map<string, number>()
  for (const call of calls) {
    const state = callState(call)
    if (state === 'error' || state === 'denied' || state === 'cancelled') continue
    const cat = categoryOf(call.name)
    if (cat === 'other') others.set(call.name, (others.get(call.name) ?? 0) + 1)
    else counts.set(cat, (counts.get(cat) ?? 0) + 1)
  }
  const parts = SUMMARY_UNITS.filter(([cat]) => counts.has(cat)).map(([cat, fmt]) => fmt(counts.get(cat)!))
  for (const [name, n] of others) parts.push(n > 1 ? `调用 ${name} ${n} 次` : `调用 ${name}`)
  if (!parts.length && thinking) parts.push('1 段思考')
  return parts.join('、')
}

interface LiveActivity {
  kind: LiveActivityKind
  group: StatusCopyGroup
  vars: StatusCopyVars
}

function liveActivity(msg: HistoryMessage): LiveActivity | null {
  const calls = msg.toolCalls ?? []
  const call = [...calls].reverse().find((item) => callState(item) === 'running')
  if (call) {
    const vars = callCopyVars(call.name, call.args)
    const special = specialGroup(call.name, call.args)
    if (special?.startsWith('mem')) return { kind: 'memory', group: special, vars }
    if (call.status === 'pending') return { kind: 'tool', group: 'pending', vars: {} }
    if (special) return { kind: 'tool', group: special, vars }
    const group = call.name.toLowerCase() === 'codemode' ? 'code' : CATEGORY_GROUP[categoryOf(call.name)] ?? 'other'
    return { kind: 'tool', group, vars }
  }
  if (msg.thinking?.trim() && !calls.length && !msg.text?.trim()) return { kind: 'think', group: 'think', vars: {} }
  return null
}

function activityKey(activity: LiveActivity | null): string {
  if (!activity) return ''
  return activity.group === 'other' || activity.group === 'mcp' ? `${activity.group}:${activity.vars.server ?? ''}:${activity.vars.tool ?? ''}` : activity.group
}

// 与桌面端同一停留时长：阶段快速来回切换时每个提示至少停留 650ms，避免闪烁
function useHeldActivity(next: LiveActivity | null): LiveActivity | null {
  const [shown, setShown] = useState(next)
  const since = useRef(Date.now())
  const key = activityKey(next)
  const shownKey = activityKey(shown)
  useEffect(() => {
    if (key === shownKey) return undefined
    const wait = shown ? Math.max(0, since.current + 650 - Date.now()) : 0
    const timer = window.setTimeout(() => {
      since.current = Date.now()
      setShown(next)
    }, wait)
    return () => window.clearTimeout(timer)
  }, [key, shownKey])
  return shown && key === shownKey ? next : shown
}

// 同一状态每 3 秒换一条文案（最近 3 条不重复），与桌面端共用文案库与抽取规则
function useStatusCopy(group: StatusCopyGroup | null, vars: StatusCopyVars, key: string | null = group): string | null {
  'use no memo'
  const ref = useRef<RotationState | null>(null)
  const [, setTick] = useState(0)
  const now = Date.now()
  const prior = ref.current?.key === key ? ref.current : null
  const elapsed = prior ? now - prior.since : 0
  const all = { ...vars, seconds: elapsed >= 5000 ? Math.floor(elapsed / 1000) : undefined }
  const state = group && key ? rotateCopy(ref.current, { key, group, vars: all, now }) : null
  ref.current = state
  const wait = state && group ? (copyUsesClock(group, state.index) ? 1000 - (now % 1000) : state.at + STATUS_COPY_ROTATE_MS - now) : null
  useEffect(() => {
    if (wait === null) return undefined
    const timer = window.setTimeout(() => setTick((n) => n + 1), Math.max(0, wait))
    return () => window.clearTimeout(timer)
  })
  return group && state ? renderCopy(group, state.index, 'zh', all) : null
}

function PendingReply({ plain = false }: { plain?: boolean }): ReactElement {
  const text = useStatusCopy('awaitReply', {})
  return (
    <div className={plain ? 'rw-pending' : 'v3-process-head rw-pending'} role="status" aria-label={renderCopy('awaitReply', 0, 'zh')}>
      <TermSpinner variant="await" />
      <span className={plain ? undefined : 'v3-process-count'} aria-hidden="true"><Shimmer active>{text ?? ''}</Shimmer></span>
    </div>
  )
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return undefined
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [active])
  return now
}

function StepRow({
  call,
  client,
  sessionId,
  messageId,
  onOpenImage
}: {
  call: HistoryToolCall
  client: RemoteClient
  sessionId: string
  messageId: string
  onOpenImage: (url: string) => void
}): ReactElement {
  const [open, setOpen] = useState(false)
  const category = categoryOf(call.name)
  const state = callState(call)
  const running = state === 'running'
  const now = useNow(running && !!call.startedAt)
  const [done, active, failed] = VERBS[category]
  const label =
    category === 'other' ? call.name : state === 'error' ? failed : running ? active : done
  const verbSaysFailed = state === 'error' && label === failed && failed !== done
  const target = stepTarget(call, category)
  const imageIndexes = call.imageIndexes ?? call.images?.map(img => img.index)
  return (
    <div className="ui-collapsible v3-step" data-state={state} data-tool={call.name} data-depth="0">
      <div className="ui-collapsible__head v3-step-head" data-tone="muted" data-size="compact" data-row-hover="">
        <button type="button" className="ui-collapsible__trigger" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="remote-step">
          <span className="ui-collapsible__icon" aria-hidden="true">
            <ICON category={category} />
          </span>
          <span className="ui-collapsible__label">
            <span className="v3-step-line" title={`${label} ${target.text}`.trim()}>
              <span className="v3-step-label" data-failed={verbSaysFailed || undefined}>
                <Shimmer active={running}>{label}</Shimmer>
              </span>
              {state === 'denied' ? <Ban size={13} className="v3-step-deny" /> : null}
              {target.text ? (
                <span className="v3-step-target" data-code={target.code || undefined}>
                  {target.text}
                </span>
              ) : null}
              {running && call.startedAt ? <span className="v3-step-time ui-num" aria-hidden="true">{formatDuration(now - call.startedAt)}</span> : null}
              {category === 'command' && state === 'ok' ? (
                <span className="v3-step-state" role="img" aria-label="完成"><Check size={13} /></span>
              ) : null}
              {state === 'error' && !verbSaysFailed ? (
                <span className="v3-step-fail" role="img" aria-label="失败"><X size={13} /></span>
              ) : null}
            </span>
          </span>
        </button>
      </div>
      {open ? (
        <div className="ui-collapsible__panel v3-step-panel">
          <div className="v3-step-detail" data-kind={category}>
            {category === 'command' && target.text ? (
              <section className="v3-step-sec" data-sec="command">
                <pre className="v3-step-cmd-line"><span className="v3-step-cmd-prompt" aria-hidden>$ </span>{pickArg(call, ['command', 'cmd']) || target.text}</pre>
              </section>
            ) : call.args && category !== 'read' ? (
              <section className="v3-step-sec" data-sec="args">
                <div className="v3-step-sec-head">参数</div>
                <pre className="v3-step-pre args">{JSON.stringify(call.args, null, 2)}</pre>
              </section>
            ) : null}
            {call.output ? (
              <section className="v3-step-sec" data-sec="output">
                <pre className="v3-step-pre out" data-error={state === 'error' || undefined}>{call.output}</pre>
              </section>
            ) : state === 'ok' ? <div className="v3-step-note">没有输出</div> : null}
            {imageIndexes?.length ? (
              <div className="v3-step-images">
                {imageIndexes.map(index => (
                  <RemoteImageThumb key={index} client={client} sessionId={sessionId} messageId={messageId} index={index} onOpen={onOpenImage} />
                ))}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}

function ThinkingRow({ text, live }: { text: string; live: boolean }): ReactElement {
  const [open, setOpen] = useState(false)
  const peek = text.replace(/\s+/g, ' ').trim()
  return (
    <div className="ui-collapsible v3-think v3-step" data-live={live || undefined} data-open={open || undefined} data-row="step">
      <div className="ui-collapsible__head v3-step-head v3-think-step" data-tone="muted" data-size="compact" data-row-hover="">
        <button type="button" className="ui-collapsible__trigger" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <span className="ui-collapsible__icon" aria-hidden="true"><Brain size={13} /></span>
          <span className="ui-collapsible__label">
            <span className="v3-step-line">
              <span className="v3-step-label"><Shimmer active={live}>思考</Shimmer></span>
              {!open ? <span className="v3-step-target v3-think-peek">{peek}</span> : null}
            </span>
          </span>
        </button>
      </div>
      {open ? (
        <div className="ui-collapsible__panel v3-step-panel">
          <div className="v3-think-body">{text}</div>
        </div>
      ) : null}
    </div>
  )
}

function TurnProcess({
  msg,
  live,
  children
}: {
  msg: HistoryMessage
  live: boolean
  children: ReactNode
}): ReactElement {
  const [toggled, setToggled] = useState<boolean | null>(null)
  const open = toggled ?? live
  const calls = msg.toolCalls ?? []
  const failed = calls.filter((c) => callState(c) === 'error').length
  const starts = calls.map((c) => c.startedAt).filter((v): v is number => typeof v === 'number')
  const now = useNow(live && starts.length > 0)
  const elapsed = live && starts.length ? formatDuration(now - Math.min(...starts)) : null
  const activity = useHeldActivity(live ? liveActivity(msg) : null)
  const copy = useStatusCopy(activity?.group ?? null, activity?.vars ?? {}, activity ? activityKey(activity) : null)
  return (
    <div className="ui-collapsible v3-process" data-live={live || undefined} data-expanded={open || undefined} data-testid="remote-process">
      <div className="ui-collapsible__head v3-process-head" data-tone="muted" data-size="compact">
        <button type="button" className="ui-collapsible__trigger" aria-expanded={open} onClick={() => setToggled(!open)}>
          {live ? (
            <span className="ui-collapsible__icon" aria-hidden="true">
              <TermSpinner variant={activity ? GROUP_ANIMATION[activity.group] : 'orbit'} />
            </span>
          ) : null}
          <span className="ui-collapsible__label">
            <span className="v3-process-line">
              <span className="v3-process-count" data-kind="actions" data-activity={activity?.kind}>
                {copy ? <Shimmer active>{copy}</Shimmer> : processSummary(calls, !!msg.thinking?.trim()) || `${calls.length} 次操作`}
              </span>
              {failed ? <span className="v3-steps-stats" data-kind="failed">{failed} 个失败</span> : null}
              {elapsed ? <span className="v3-process-count ui-num" data-kind="elapsed" aria-hidden="true">{elapsed}</span> : null}
            </span>
          </span>
          <Chevron expanded={open} />
        </button>
      </div>
      {open ? (
        <div className="ui-collapsible__panel v3-step-panel">
          <div className="v3-process-body" role="group" aria-label="过程">
            <div className="v3-process-seg">
              <section className="v3-steps" aria-label="过程">
                <div className="v3-steps-list">{children}</div>
              </section>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function TurnMeta({ msg, models }: { msg: HistoryMessage; models: readonly RemoteModel[] }): ReactElement | null {
  const calls = msg.toolCalls ?? []
  const parts: Array<'think' | 'tool' | 'fail'> = []
  if (msg.thinking?.trim()) parts.push('think')
  for (const call of calls) {
    const kind = callState(call) === 'error' ? 'fail' : 'tool'
    if (kind === 'fail' || parts[parts.length - 1] !== 'tool') parts.push(kind)
  }
  const starts = calls.map((c) => c.startedAt).filter((v): v is number => typeof v === 'number')
  const ends = calls.map((c) => c.endedAt).filter((v): v is number => typeof v === 'number')
  const elapsed = msg.elapsedMs || (starts.length && ends.length ? Math.max(...ends) - Math.min(...starts) : 0)
  const took = elapsed > 0 ? formatDuration(elapsed) : null
  const model = modelLabel(msg, models)
  if (!msg.text && !calls.length && !msg.timestamp && !model) return null
  return (
    <div className="v3-msg-meta v3-turn-meta" data-testid="remote-turn-meta">
      {calls.length ? (
        <span className="ui-bare-btn v3-operation-trigger" data-sum="">
          <span className="v3-process-strip" aria-hidden="true">
            {parts.map((kind, i) => (
              <i key={i} data-kind={kind} data-part={i} />
            ))}
          </span>
          <span className="v3-operation-count">{calls.length} 次操作</span>
        </span>
      ) : null}
      {took ? <span className="v3-turn-receipt" data-sum="">{took}</span> : null}
      {msg.timestamp ? (
        <span className="v3-msg-meta-part">
          <time className="v3-time ui-num" dateTime={new Date(msg.timestamp).toISOString()}>{formatClock(msg.timestamp)}</time>
        </span>
      ) : null}
      {model ? <span className="v3-act-model" title={msg.model}>{model}</span> : null}
      {msg.text?.trim() && <CopyButton className="v3-msg-btn v3-msg-meta-copy" label="复制回复" text={msg.text} />}
    </div>
  )
}

function UserMessage({
  msg,
  client,
  sessionId,
  onOpenImage
}: {
  msg: HistoryMessage
  client: RemoteClient
  sessionId: string
  onOpenImage: (url: string) => void
}): ReactElement {
  const paragraphs = (msg.text ?? '').split(/\n{2,}/)
  return (
    <article className="v3-msg user" data-msg-id={msg.id}>
      <div className="v3-user-body">
        {msg.qa?.length ? (
          <div className="v3-qa">
            {msg.qa.map((item, i) => (
              <div className="v3-qa-item" key={i}>
                <div className="v3-qa-q">{item.question}</div>
                {item.answer && <div className="v3-qa-a">{item.answer}</div>}
              </div>
            ))}
          </div>
        ) : <div className="v3-bubble">
          {msg.text ? (
            <div className="v3-user-text" data-user-text="">
              {paragraphs.map((p, i) => (
                <p key={i} className="v3-user-p">{p}</p>
              ))}
            </div>
          ) : null}
          {msg.images?.length ? (
            <div className="rw-thumbs">
              {msg.images.map((img, i) => (
                <RemoteImageThumb key={img.index ?? i} client={client} sessionId={sessionId} messageId={msg.id} index={img.index ?? i} onOpen={onOpenImage} />
              ))}
            </div>
          ) : null}
        </div>}
        <div className="v3-msg-meta v3-user-actions" role="toolbar" aria-label="消息操作">
          {msg.text ? <CopyButton className="v3-msg-btn" text={msg.text} /> : null}
          {msg.timestamp ? (
            <time className="v3-time ui-num" dateTime={new Date(msg.timestamp).toISOString()}>{formatClock(msg.timestamp)}</time>
          ) : null}
        </div>
      </div>
    </article>
  )
}

function AssistantMessage({
  msg,
  ink,
  receipt,
  models,
  tail,
  live,
  footer,
  client,
  sessionId,
  onOpenArtifact,
  onOpenImage
}: {
  msg: HistoryMessage
  ink?: Ink
  receipt?: HistoryMessage
  models: readonly RemoteModel[]
  tail: boolean
  live: boolean
  footer?: ReactNode
  client: RemoteClient
  sessionId: string
  onOpenArtifact: (artifact: RemoteArtifact) => void
  onOpenImage: (url: string) => void
}): ReactElement {
  const error = msg.error || (msg.isError ? msg.errorMessage : undefined)
  const thinking = msg.thinking?.trim()
  const hasProcess = !!thinking || !!msg.toolCalls?.length
  const prose = msg.text?.trim() ? (
    <div className="v3-process-notes">
      <div className="v3-para" data-ink={ink ? '' : undefined}>
        {ink ? <ReplyInk quote={ink.quote} ink={ink.color} /> : null}
        <MarkdownView text={msg.text} live={live && !msg.toolCalls?.length} />
      </div>
    </div>
  ) : null
  const process = hasProcess ? (
    <TurnProcess msg={msg} live={live}>
      {thinking ? <ThinkingRow text={thinking} live={live && !msg.toolCalls?.length && !msg.text?.trim()} /> : null}
      {msg.toolCalls?.map((call) => (
        <StepRow key={call.id} call={call} client={client} sessionId={sessionId} messageId={msg.id} onOpenImage={onOpenImage} />
      ))}
    </TurnProcess>
  ) : null
  return (
    <article className={`v3-msg assistant${live ? ' streaming' : ''}`} data-turn-id={msg.id} data-tail={tail || undefined} data-transcript-view="concise">
      <div className="v3-assistant-body">
        <div className="v3-spread" data-live={live || undefined}>
          {msg.toolCalls?.length ? prose : null}
          {process}
          {!msg.toolCalls?.length ? prose : null}
          {live && !prose && !process && !error && <PendingReply plain />}
        </div>
        {error ? (
          <div className="ui-card ui-card--pad-md" data-tone="fail" role="alert">
            <div className="ui-card__head">
              <CardStatus tone="fail" icon={<AlertCircle size={14} />}>出错了</CardStatus>
            </div>
            <div className="ui-card__body">{error}</div>
          </div>
        ) : null}
        {msg.artifacts?.length ? (
          <div className="rw-artifacts">
            {msg.artifacts.map((art) => (
              <Btn key={art.id} size="sm" onClick={() => onOpenArtifact(art)}>
                <FileText size={14} />
                {art.filename}
              </Btn>
            ))}
          </div>
        ) : null}
        {!live && receipt ? <TurnMeta msg={receipt} models={models} /> : null}
        {footer}
      </div>
    </article>
  )
}

function ChangesCard({ changes, onOpen }: { changes: RemoteSessionChanges; onOpen: () => void }): ReactElement {
  return (
    <button type="button" className="rw-changes" aria-haspopup="dialog" onClick={onOpen} data-testid="remote-changes">
      <Code size={18} />
      <span>改了 {changes.total} 个文件{changes.added || changes.removed ? <DiffCounts added={changes.added} removed={changes.removed} /> : null}</span>
      <ChevronRight size={16} />
    </button>
  )
}

interface Ink { quote: string; color: SuggestionInk }

interface MessageListProps {
  /** 最后一条回复里要用荧光笔划出的问题 */
  ink?: Ink
  client: RemoteClient
  /** 列表被首页盖住时两项都不传：没看到的不能算已读 */
  unread: boolean
  unreadRunIds?: string[]
  onSeen: () => void
  sessionId: string | null
  messages: readonly HistoryMessage[]
  models: readonly RemoteModel[]
  hasMore: boolean
  loadingMore: boolean
  /** 第一页还没读到 */
  loading: boolean
  readFailed: boolean
  running: boolean
  /** 工作区的改动，挂在最后一轮做完的回复下面 */
  changes: RemoteSessionChanges | null
  onOpenChanges: () => void
  jumpTarget?: { id: string; seq: number } | null
  onJumpHandled?: () => void
  onLoadMore: () => void
  onOpenArtifact: (artifact: RemoteArtifact) => void
  onOpenImage: (url: string) => void
}

function captureAnchor(el: HTMLElement | null): { id: string; offset: number } | null {
  if (!el) return null
  const top = el.getBoundingClientRect().top
  for (const node of el.querySelectorAll<HTMLElement>('article[data-msg-id], article[data-turn-id]')) {
    const rect = node.getBoundingClientRect()
    if (rect.bottom > top) return { id: node.dataset.msgId ?? node.dataset.turnId ?? '', offset: rect.top - top }
  }
  return null
}

export function MessageList({
  ink,
  client,
  unread,
  unreadRunIds,
  onSeen,
  sessionId,
  messages,
  models,
  hasMore,
  loadingMore,
  loading,
  readFailed,
  running,
  changes,
  onOpenChanges,
  jumpTarget,
  onJumpHandled,
  onLoadMore,
  onOpenArtifact,
  onOpenImage
}: MessageListProps): ReactElement {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const pinnedRef = useRef(true)
  const topRef = useRef(0)
  const widthRef = useRef(0)
  const settleUntilRef = useRef(0)
  const restoredRef = useRef(false)
  const rememberTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [showJump, setShowJump] = useState(false)
  const [windowState, setWindowState] = useState<{ sessionId: string | null; window: MessageWindow | null }>({ sessionId, window: null })
  const messageWindow = windowState.sessionId === sessionId ? windowState.window : null
  const ids = useMemo(() => messages.map((msg) => msg.id), [messages])
  const { start, end } = windowRange(ids, messageWindow)
  const trimmedEnd = end < messages.length
  const visible = useMemo(() => messages.slice(start, end), [messages, start, end])
  const receipts = useMemo(() => assistantRows(visible), [visible])
  const anchorRef = useRef<{ id: string; offset: number } | null>(null)
  const earlierRef = useRef<{ firstId: string; anchor: { id: string; offset: number } | null } | null>(null)
  const autoTriedRef = useRef<string | null>(null)
  const pendingJumpRef = useRef<string | null>(null)

  useLayoutEffect(() => {
    pinnedRef.current = true
    topRef.current = 0
    earlierRef.current = null
    anchorRef.current = null
    autoTriedRef.current = null
    pendingJumpRef.current = null
    setShowJump(false)
  }, [sessionId])

  useEffect(() => {
    if (!jumpTarget) return
    const idx = ids.indexOf(jumpTarget.id)
    if (idx < 0) return
    pinnedRef.current = false
    pendingJumpRef.current = jumpTarget.id
    if (idx < start || idx >= end) {
      setWindowState({ sessionId, window: windowOf(ids, { start: Math.max(0, idx - 15), end: Math.min(ids.length, idx + 85) }) })
    } else {
      const el = scrollRef.current
      const node = el?.querySelector<HTMLElement>(`article[data-msg-id="${CSS.escape(jumpTarget.id)}"], article[data-turn-id="${CSS.escape(jumpTarget.id)}"]`)
      if (el && node) {
        el.scrollTop += node.getBoundingClientRect().top - el.getBoundingClientRect().top - 12
        topRef.current = el.scrollTop
        setShowJump(el.scrollHeight - el.scrollTop - el.clientHeight > 160)
        pendingJumpRef.current = null
        onJumpHandled?.()
      }
    }
  }, [jumpTarget, ids, start, end, sessionId, onJumpHandled])

  useLayoutEffect(() => {
    const targetId = pendingJumpRef.current
    if (!targetId) return
    const el = scrollRef.current
    const node = el?.querySelector<HTMLElement>(`article[data-msg-id="${CSS.escape(targetId)}"], article[data-turn-id="${CSS.escape(targetId)}"]`)
    if (el && node) {
      el.scrollTop += node.getBoundingClientRect().top - el.getBoundingClientRect().top - 12
      topRef.current = el.scrollTop
      setShowJump(el.scrollHeight - el.scrollTop - el.clientHeight > 160)
      pendingJumpRef.current = null
      onJumpHandled?.()
    }
  }, [start, end, ids, onJumpHandled])

  useLayoutEffect(() => {
    if (!sessionId || !messages.length || restoredRef.current) return
    const el = scrollRef.current
    if (!el) return
    restoredRef.current = true
    const point = client.reading.point(sessionId)
    if (!point) return
    const node = el.querySelector(`article[data-msg-id="${CSS.escape(point.id)}"], article[data-turn-id="${CSS.escape(point.id)}"]`)
    if (!node) return
    el.scrollTop += node.getBoundingClientRect().top - el.getBoundingClientRect().top - point.offset
    pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    setShowJump(!pinnedRef.current)
  }, [client, sessionId, messages])

  useEffect(() => {
    if (!sessionId || !(unread || unreadRunIds?.length) || showJump || trimmedEnd) return
    const timer = setTimeout(() => {
      if (document.visibilityState === 'visible' && pinnedRef.current && scrollRef.current?.clientHeight) {
        onSeen()
        if (unreadRunIds?.length) void client.markSeen(sessionId, unreadRunIds).catch(() => undefined)
      }
    }, 250)
    return () => clearTimeout(timer)
  }, [client, sessionId, unread, unreadRunIds, onSeen, showJump, trimmedEnd])

  useLayoutEffect(() => {
    const el = scrollRef.current
    return () => {
      clearTimeout(rememberTimer.current)
      if (el && sessionId && restoredRef.current && !pinnedRef.current) {
        const point = captureAnchor(el)
        if (point) client.reading.remember(sessionId, point)
      }
    }
  }, [client, sessionId])

  const moveWindow = (next: MessageWindow | null): void => {
    anchorRef.current = captureAnchor(scrollRef.current)
    setWindowState({ sessionId, window: next })
  }

  const scrollToBottom = (smooth = false): void => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: smooth && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant' })
    topRef.current = el.scrollTop
    pinnedRef.current = true
    setShowJump(false)
  }

  // 挪动窗口后按挪动前视口顶部那条消息找回位置；浏览器自带的滚动锚定不一定可用，这里自己量一遍
  useLayoutEffect(() => {
    const anchor = anchorRef.current
    anchorRef.current = null
    const el = scrollRef.current
    if (!anchor || !el) return
    const node = el.querySelector(`article[data-msg-id="${CSS.escape(anchor.id)}"], article[data-turn-id="${CSS.escape(anchor.id)}"]`)
    if (node) el.scrollTop += node.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.offset
  }, [start, end])

  // 向服务端翻到的更早一页先挂进窗口，再按点击时的位置找回
  useLayoutEffect(() => {
    const pending = earlierRef.current
    if (!pending) return
    const at = ids.indexOf(pending.firstId)
    if (at > 0 && ids[0] !== pending.firstId) {
      earlierRef.current = null
      anchorRef.current = pending.anchor
      setWindowState({ sessionId, window: windowOf(ids, earlierRange({ start: at, end }, at)) })
      return
    }
    if (!loadingMore) earlierRef.current = null
  }, [ids, loadingMore, end, sessionId])

  useEffect(() => {
    if (pinnedRef.current) scrollToBottom(false)
  }, [messages, running, sessionId, start, end])

  // 键盘、审批卡、右栏弹出会压缩视口，图片和字体加载会撑高内容：本来在底部就继续贴着底部
  const innerRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const el = scrollRef.current
    const inner = innerRef.current
    if (!el || !inner) return undefined
    widthRef.current = el.offsetWidth
    const observer = new ResizeObserver(() => {
      if (el.offsetWidth !== widthRef.current) {
        widthRef.current = el.offsetWidth
        settleUntilRef.current = performance.now() + 1000
      }
      if (!pinnedRef.current) return
      el.scrollTop = el.scrollHeight
      topRef.current = el.scrollTop
    })
    observer.observe(el)
    // 输入框长高时变的是内边距，默认只看内容区收不到
    observer.observe(inner, { box: 'border-box' })
    return () => observer.disconnect()
  }, [sessionId])

  const onScroll = (): void => {
    const el = scrollRef.current
    if (!el) return
    // 旋转、折叠时 iOS 会自己把位置往上挪，可能早于也可能晚于 ResizeObserver，不能当成人在往上滚
    if (pinnedRef.current && (el.offsetWidth !== widthRef.current || performance.now() < settleUntilRef.current)) {
      el.scrollTop = el.scrollHeight
      topRef.current = el.scrollTop
      return
    }
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight
    // 滚到底之后内容又变长时，滚动事件会比 ResizeObserver 先到，这时离底部很远但人没动过；只有往上移才算离开底部
    const movedUp = el.scrollTop < topRef.current - 1
    topRef.current = el.scrollTop
    const nearBottom = dist < 80 || (pinnedRef.current && !movedUp)
    pinnedRef.current = nearBottom && !trimmedEnd
    clearTimeout(rememberTimer.current)
    if (sessionId && restoredRef.current) rememberTimer.current = setTimeout(() => {
      client.reading.remember(sessionId, pinnedRef.current ? null : captureAnchor(el))
    }, 200)
    setShowJump(trimmedEnd || (!nearBottom && dist > 160))
    if (trimmedEnd && dist < 240 && !anchorRef.current) moveWindow(windowOf(ids, laterRange({ start, end }, ids.length)))
    if (!pinnedRef.current && restoredRef.current && el.scrollTop < 120 && !loadingMore && !earlierRef.current && !anchorRef.current) {
      if (start > 0) {
        moveWindow(windowOf(ids, earlierRange({ start, end })))
      } else if (hasMore && ids[0] && autoTriedRef.current !== ids[0]) {
        autoTriedRef.current = ids[0]
        earlierRef.current = { firstId: ids[0], anchor: captureAnchor(el) }
        onLoadMore()
      }
    }
  }

  const onEarlier = (): void => {
    if (start > 0) {
      moveWindow(windowOf(ids, earlierRange({ start, end })))
      return
    }
    autoTriedRef.current = null
    earlierRef.current = { firstId: ids[0] ?? '', anchor: captureAnchor(scrollRef.current) }
    onLoadMore()
  }

  const onJump = (): void => {
    pinnedRef.current = true
    if (messageWindow) setWindowState({ sessionId, window: null })
    scrollToBottom(!messageWindow)
  }

  if (!sessionId) {
    return (
      <div className="rw-stream-host">
        <div className="rw-hero"><BrandMark size={40} /><h2 className="rw-hero-ask">要做什么？</h2></div>
      </div>
    )
  }

  // 运行中的那一轮：最后一条助手消息
  let liveIndex = -1
  if (running) {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'assistant') { liveIndex = i; break }
      if (messages[i].role === 'user') break
    }
  }

  const doneIndex = changes?.total ? lastDoneTurn(messages, running) : -1

  return (
    <div className="rw-stream-host">
      <div className="rw-stream-scroll v3-stream" ref={scrollRef} onScroll={onScroll} data-testid="remote-message-list">
        <div className="rw-stream" ref={innerRef}>
          {hasMore || start > 0 ? (
            <Btn variant="ghost" size="sm" className="rw-load-more" disabled={loadingMore} onClick={onEarlier}>
              {loadingMore ? '正在加载…' : '加载更早消息'}
            </Btn>
          ) : null}

          {messages.length === 0 && loading ? <div className="rw-skeleton" role="status" aria-label="正在读取会话">{Array.from({ length: 4 }, (_, i) => <span key={i} />)}</div>
            : !readFailed && !running && messages.length === 0 ? <div className="rw-hero"><BrandMark size={40} /><p>还没有内容</p></div> : null}

          {visible.map((msg, offset) => {
            const i = start + offset
            if (msg.role === 'user') return <UserMessage key={msg.id} msg={msg} client={client} sessionId={sessionId} onOpenImage={onOpenImage} />
            if (msg.role === 'bash' && msg.bash) {
              return <article key={msg.id} className="v3-msg bash" data-msg-id={msg.id}>
                <StepRow client={client} sessionId={sessionId} messageId={msg.id} onOpenImage={onOpenImage}
                  call={{ id: msg.id, name: 'bash', args: { command: msg.bash.command }, output: msg.text,
                    cancelled: msg.bash.cancelled, status: msg.bash.exitCode ? 'error' : 'ok' }} />
              </article>
            }
            if (msg.role === 'system' || msg.role === 'note') {
              return msg.text ? <div key={msg.id} className="rw-system-line">{msg.text}</div> : null
            }
            if (msg.role !== 'assistant' && msg.role !== 'toolResult') return null
            return (
              <AssistantMessage
                key={msg.id}
                msg={msg}
                receipt={receipts.get(msg.id)}
                models={models}
                ink={i === messages.length - 1 && !trimmedEnd ? ink : undefined}
                tail={i === messages.length - 1}
                live={i === liveIndex}
                footer={i === doneIndex ? <ChangesCard changes={changes!} onOpen={onOpenChanges} /> : undefined}
                client={client}
                sessionId={sessionId}
                onOpenArtifact={onOpenArtifact}
                onOpenImage={onOpenImage}
              />
            )
          })}

          {!trimmedEnd && running && liveIndex < 0 ? (
            <article className="v3-msg assistant streaming" data-tail="">
              <div className="v3-assistant-body">
                <PendingReply />
              </div>
            </article>
          ) : null}
        </div>
      </div>

      {showJump || trimmedEnd ? (
        <div className="v3-jump rw-jump">
          <Btn icon className="ui-btn--round v3-jump-btn" aria-label="回到底部" onClick={onJump}>
            <ArrowDown size={16} />
          </Btn>
        </div>
      ) : null}
    </div>
  )
}
