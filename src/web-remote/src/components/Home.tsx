// 手机布局的首页：进来先看到会话，点进去才是聊天。宽屏侧栏常驻，用的是 Sidebar。
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { Archive, ArrowLeft, Check, ChevronDown, Folder, ListFilter, Monitor, Plus, Search, SlidersHorizontal, X } from '@icons'
import type { RemotePendingQuestion } from '@shared/remote-protocol'
import { isRunnerBusy, type Connection, type ProjectItem, type RunnerItem, type SearchHit, type SessionListItem, type StreamState } from '../api/client'
import { agoText, homeGroups, sessionTime, type HomeGroup, type HomeMark } from '../api/home-groups'
import { loadHomeByProject, saveHomeByProject } from '../api/storage'
import { useBodySearch } from '../useBodySearch'
import { useLongPress } from '../useLongPress'
import { useOverlayBack } from '../useOverlayBack'
import { ActionSheet, Sheet } from './ActionSheet'
import { isApprovalQuestion } from './ApprovalAndQuestion'
import { BrandMark, TermSpinner } from './DesktopUi'

/** 项目里会话多时先露出这么多条 */
const FOLD_AT = 5

interface HomeProps {
  /** 触屏宽屏时它是左栏：给宽度，并标出右边开着的会话 */
  side?: { width: number; active: string | null }
  hidden: boolean
  /** 被设置页整页盖住：看不见的东西不该还能聚焦、被读屏读到 */
  covered: boolean
  connection: Connection
  connections: readonly Connection[]
  streamState: StreamState
  unauthorized: boolean
  /** 还没从电脑读到过列表 */
  loading: boolean
  banner: ReactNode
  sessions: readonly SessionListItem[]
  projects: readonly ProjectItem[]
  runners: readonly RunnerItem[]
  questions: readonly RemotePendingQuestion[]
  unread: ReadonlySet<string>
  onOpen: (id: string | null) => void
  onNew: (projectId?: string) => void
  onMenu: (id: string, at: Element) => void
  onSearch?: (query: string) => Promise<{ hits?: SearchHit[] }>
  onSettings: () => void
  onSwitchConnection: (id: string) => void
  onAddDevice?: () => void
  onRepair: () => void
}

const titleOf = (s: SessionListItem): string => s.title || '未命名会话'

export function Home({
  side, hidden, covered, connection, connections, streamState, unauthorized, loading, banner, sessions, projects, runners, questions, unread,
  onOpen, onNew, onMenu, onSearch, onSettings, onSwitchConnection, onAddDevice, onRepair
}: HomeProps): ReactElement {
  const [byProject, setByProject] = useState(loadHomeByProject)
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set())
  const [full, setFull] = useState<ReadonlySet<string>>(new Set())
  const [searching, setSearching] = useState(false)
  const [archived, setArchived] = useState(false)
  const [sheet, setSheet] = useState<{ kind: 'filter' | 'computers'; at: Element } | null>(null)
  const [query, setQuery] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const longPress = useLongPress()
  const q = query.trim().toLowerCase()
  const body = useBodySearch(q, connection.id, onSearch)

  const endSearch = (): void => { setSearching(false); setQuery('') }
  useOverlayBack([{ open: !hidden && searching, close: endSearch }, { open: !hidden && archived, close: () => setArchived(false) }])
  useEffect(() => { if (searching) input.current?.focus() }, [searching])

  const running = new Set(runners.flatMap((r) => (isRunnerBusy(r) && r.sessionId ? [r.sessionId] : [])))
  const asks = new Map<string, RemotePendingQuestion>()
  for (const item of questions) if (item.sessionId && !asks.has(item.sessionId)) asks.set(item.sessionId, item)
  const projectName = (s: SessionListItem): string => projects.find((p) => p.id === s.projectId)?.name || s.cwdName || ''
  const mark = (s: SessionListItem): HomeMark => (asks.has(s.id) ? 'ask' : running.has(s.id) ? 'running' : unread.has(s.id) ? 'unread' : null)
  const live = sessions.filter((s) => !s.archivedAt)
  // 列表里找不到对应会话的提问单独成行，免得没有入口
  const loose = questions.filter((item) => !live.some((s) => s.id === item.sessionId))
  const old = sessions.filter((s) => s.archivedAt).sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0))

  const row = (s: SessionListItem, inProject = false, note?: string): ReactElement => {
    const state = s.archivedAt ? null : mark(s)
    const ask = asks.get(s.id)
    const reply = state === 'unread' ? s.lastReply?.text : undefined
    const sub = note ?? (ask ? `${isApprovalQuestion(ask) ? '等你确认' : '等你回答'} · ${ask.title}` : [inProject ? '' : projectName(s), reply].filter(Boolean).join(' · '))
    const label = { ask: '', running: '，运行中', unread: '，未读' }[state ?? 'ask']
    return (
      <li key={s.id}>
        <button type="button" className="rw-row" data-mark={state ?? undefined} data-active={side?.active === s.id || undefined} aria-current={side?.active === s.id || undefined} aria-label={`${titleOf(s)}${sub ? `，${sub}` : ''}${label}`}
          {...longPress((at) => onMenu(s.id, at))} onClick={() => onOpen(s.id)} data-testid="remote-home-row">
          <span className="rw-row-main">
            <span className="rw-row-title" dir="auto">{titleOf(s)}</span>
            {sub ? <span className="rw-row-sub">{sub}</span> : null}
          </span>
          {state === 'running' ? <TermSpinner /> : state === 'ask' ? null : <span className="rw-row-time">{agoText(s.archivedAt ?? sessionTime(s))}</span>}
          {state === 'ask' || state === 'unread' ? <span className="rw-row-dot" data-kind={state} /> : null}
        </button>
      </li>
    )
  }

  const toggle = (set: ReadonlySet<string>, key: string): Set<string> => {
    const next = new Set(set)
    if (!next.delete(key)) next.add(key)
    return next
  }

  const section = (g: HomeGroup, index: number): ReactElement => {
    const shut = !!g.project && closed.has(g.key)
    // 只多一个时直接列出来，「还有 1 个」占的地方和它一样大
    const items = shut ? [] : g.project && !full.has(g.key) && g.items.length > FOLD_AT + 1 ? g.items.slice(0, FOLD_AT) : g.items
    const rest = shut ? 0 : g.items.length - items.length
    return (
      <section key={g.key} data-testid="remote-home-group" data-group={g.key}>
        {g.project ? (
          <div className="rw-group">
            <button type="button" aria-expanded={!shut} onClick={() => setClosed((set) => toggle(set, g.key))}>
              <Folder size={15} aria-hidden /><h2>{g.title}</h2><ChevronDown size={12} aria-hidden />
            </button>
            {g.project.id ? <button type="button" className="rw-icon" aria-label={`在「${g.title}」新建任务`} onClick={() => onNew(g.project!.id)}><Plus size={18} /></button> : null}
          </div>
        ) : index ? <h2 className="rw-group">{g.title}</h2> : null}
        <ul>{items.map((s) => row(s, !!g.project))}</ul>
        {rest > 0 ? <button type="button" className="rw-rest" onClick={() => setFull((set) => toggle(set, g.key))}>还有 {rest} 个</button> : null}
      </section>
    )
  }

  const groups = homeGroups(live, byProject, projectName, mark)
  const hits = q ? live.filter((s) => titleOf(s).toLowerCase().includes(q) || projectName(s).toLowerCase().includes(q)) : []
  const bodyHits = body.hits.flatMap((hit) => {
    const s = sessions.find((item) => item.id === hit.sessionId)
    return s ? [{ s, hit }] : []
  })
  const dot = unauthorized ? 'fail' : streamState === 'open' ? 'ok' : 'wait'

  return (
    <div className="rw-home" data-side={side ? '' : undefined} style={side ? { width: side.width } : undefined} inert={hidden || covered} data-hidden={hidden || undefined} data-testid="remote-home">
      <header className="rw-bar">
        {archived ? (
          <>
            <button type="button" className="rw-round" aria-label="返回" onClick={() => setArchived(false)}><ArrowLeft size={20} /></button>
            <h1>已归档</h1>
          </>
        ) : (
          <>
            <button type="button" className="rw-host-title" aria-haspopup="dialog" onClick={(event) => setSheet({ kind: 'computers', at: event.currentTarget })} data-testid="remote-home-computer">
              <span className="rw-brand"><BrandMark size={24} /><span className="rw-row-dot" data-kind={dot} /></span><span>{connection.computerName}</span><ChevronDown size={14} aria-hidden />
            </button>
            <button type="button" className="rw-icon" aria-label="设置" onClick={onSettings} data-testid="remote-open-settings"><SlidersHorizontal size={20} /></button>
          </>
        )}
      </header>
      {unauthorized ? (
        <div className="rw-hero">
          <BrandMark size={40} />
          <h2>配对已失效</h2>
          <p>在电脑上重新生成二维码</p>
          <button type="button" className="v3w-btn primary" onClick={onRepair}>重新配对</button>
        </div>
      ) : (
        <>
          {banner}
          <div className="rw-home-list">
            {searching ? (
              <>
                {q && hits.length ? <ul>{hits.map((s) => row(s))}</ul> : null}
                {bodyHits.length ? <section><h2 className="rw-group">聊天内容</h2><ul>{bodyHits.map(({ s, hit }) => row(s, false, hit.snippet))}</ul></section> : null}
                {body.note || (q && !hits.length && !bodyHits.length) ? <p className="rw-note" role="status">{body.note || '没有找到'}</p> : null}
              </>
            ) : archived ? (old.length ? <ul>{old.map((s) => row(s))}</ul> : <p className="rw-note">没有归档的会话</p>) : (
              <>
                {loose.length ? <ul>{loose.map((item) => (
                  <li key={item.id}>
                    <button type="button" className="rw-row" data-mark="ask" onClick={() => onOpen(item.sessionId ?? null)}>
                      <span className="rw-row-main"><span className="rw-row-title">{item.title}</span><span className="rw-row-sub">{isApprovalQuestion(item) ? '等你确认' : '等你回答'}</span></span>
                      <span className="rw-row-dot" data-kind="ask" />
                    </button>
                  </li>
                ))}</ul> : null}
                {/* 排列方式和第一组标题同一行。按项目排时组名是项目名，自己占一行 */}
                {live.length || old.length ? (
                  <div className="rw-sort">
                    <h2>{groups[0]?.project ? '项目' : groups[0]?.title}</h2>
                    <button type="button" className="rw-icon" aria-label="排列方式" aria-haspopup="dialog" onClick={(event) => setSheet({ kind: 'filter', at: event.currentTarget })} data-testid="remote-home-filter"><ListFilter size={19} /></button>
                  </div>
                ) : null}
                {groups.map(section)}
                {live.length || loose.length ? null : loading ? <div className="rw-skeleton" aria-label="正在读取会话" role="status">{Array.from({ length: 6 }, (_, i) => <span key={i} />)}</div> : (
                  <div className="rw-hero"><BrandMark size={40} /><p>从下面交代第一件事</p></div>
                )}
              </>
            )}
          </div>
          {archived ? null : (
            <footer className="rw-home-foot">
              {searching ? (
                <div className="rw-dock rw-dock-search">
                  <Search size={18} aria-hidden />
                  <input ref={input} type="search" enterKeyHint="search" placeholder="搜标题和聊天内容" aria-label="搜索会话" value={query} onChange={(e) => setQuery(e.target.value)} />
                  <button type="button" className="rw-icon" aria-label="关闭搜索" onClick={endSearch}><X size={18} /></button>
                </div>
              ) : (
                <>
                  <button type="button" className="rw-dock" onClick={() => onNew()} data-testid="remote-home-new"><Plus size={18} aria-hidden />新任务</button>
                  <button type="button" className="rw-dock rw-dock-icon" aria-label="搜索" onClick={() => setSearching(true)} data-testid="remote-home-search"><Search size={18} /></button>
                </>
              )}
            </footer>
          )}
        </>
      )}
      {sheet?.kind === 'filter' ? (
        <Sheet title="排列方式" at={side && sheet.at} onClose={() => setSheet(null)}>
          <div className="rw-segment" role="group" aria-label="排列方式">
            {[false, true].map((value) => (
              <button key={String(value)} type="button" aria-pressed={byProject === value} onClick={() => { setByProject(value); saveHomeByProject(value); setSheet(null) }}>{value ? '按项目' : '按状态'}</button>
            ))}
          </div>
          <div className="rw-picker-list rw-sheet-actions">
            <button type="button" onClick={() => { setSheet(null); setArchived(true) }}><Archive size={18} /><span>已归档</span><small>{old.length}</small></button>
          </div>
        </Sheet>
      ) : null}
      {sheet?.kind === 'computers' ? (
        <ActionSheet title="电脑" at={side && sheet.at} onClose={() => setSheet(null)} actions={[
          ...connections.map((c) => ({ key: c.id, label: c.computerName, icon: c.id === connection.id ? <Check size={18} /> : <Monitor size={18} />, onPress: () => { if (c.id !== connection.id) onSwitchConnection(c.id) } })),
          ...(onAddDevice ? [{ key: 'add', label: '添加电脑', icon: <Plus size={18} />, onPress: onAddDevice }] : [])
        ]} />
      ) : null}
    </div>
  )
}
