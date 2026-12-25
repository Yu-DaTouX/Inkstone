// 侧边栏照桌面端 t3 侧栏的类名和结构写（T3SidebarShell / SidebarChrome / SidebarThreadHeader /
// SidebarThreadRow / SidebarProjectFolderHeader），样式来自 desktop-look.css 引入的桌面端样式文件。
// 手机上必须不同的地方：抽屉式打开、半屏模式、触屏下行操作常驻在当前行，写在 desktop-look.css 和 styles.css。
import { useEffect, useMemo, useState, type KeyboardEvent, type ReactElement, type ReactNode } from 'react'
import { pick } from '@shared/ui-lang'
import {
  Archive,
  Check,
  ChevronDownIcon,
  CircleDashed,
  Columns2,
  FolderCog,
  EllipsisVertical,
  Layers,
  List,
  MessageCircleQuestion,
  Pin,
  PinOff,
  SearchIcon,
  Settings,
  ShieldQuestion,
  SquarePenIcon,
  Trash2,
  Undo2,
  X,
  XIcon
} from '@icons'
import { hashedProjectTone, projectMonogram } from '@shared/project-monogram'
import type { Connection, ProjectItem, RunnerItem, SearchHit, SessionListItem, StreamState } from '../api/client'
import { useLongPress } from '../useLongPress'
import type { SidebarLayoutPref } from '../api/storage'
import type { RemotePendingQuestion } from '@shared/remote-protocol'
import { BrandMark, Btn, PanelToggleIcon, StatusDot, type StatusDotKind } from './DesktopUi'

interface SidebarProps {
  open: boolean
  narrow: boolean
  width: number
  halfMode: boolean
  layout: SidebarLayoutPref
  onToggleOpen: () => void
  onToggleHalf: () => void
  onToggleLayout: () => void
  connection: Connection
  connections: readonly Connection[]
  streamState: StreamState
  via: 'direct' | 'relay' | null
  sessions: readonly SessionListItem[]
  projects: readonly ProjectItem[]
  runners: readonly RunnerItem[]
  questions: readonly RemotePendingQuestion[]
  activeSessionId: string | null
  onSelectSession: (id: string) => void
  onNewSession: (projectId?: string) => void
  onPinSession: (id: string, pinned: boolean) => void
  onArchiveSession: (id: string, archived: boolean) => void
  onDeleteSession: (id: string) => void
  onSessionMenu: (id: string) => void
  onSearch?: (query: string) => Promise<{ hits?: SearchHit[] }>
  onOpenSettings: () => void
  onOpenUsage: () => void
  onSwitchConnection: (id: string) => void
}

// 和桌面端侧栏一样的短时间：1m、3h、2d
function relativeTime(ts: number): string {
  if (!ts) return ''
  const diff = Math.max(0, Date.now() - ts)
  const mins = Math.floor(diff / 60_000)
  if (mins < 1) return 'now'
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d`
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()}`
}

const UNGROUPED = '__general__'

type RowStatus = 'working' | 'approval' | 'input' | null

const STATUS_VIEW = {
  working: { label: '运行中', Icon: CircleDashed, className: 't3-status--working' },
  approval: { label: '等你确认', Icon: ShieldQuestion, className: 't3-status--approval' },
  input: { label: '等你回答', Icon: MessageCircleQuestion, className: 't3-status--approval' }
} as const

// 桌面端 ProjectFavicon 的首字母方块，配色公式相同
function ProjectFavicon({ projectKey, name }: { projectKey: string; name: string }): ReactElement {
  const tone = hashedProjectTone(projectKey || name)
  return (
    <span
      aria-hidden
      className="t3-favicon t3-favicon--initials t3-icon--md"
      style={{
        color: `color-mix(in srgb, var(--data-${tone}) 35%, var(--fg2))`,
        backgroundColor: `color-mix(in srgb, var(--data-${tone}) 10%, var(--alpha-2))`
      }}
    >
      {projectMonogram(name)}
    </span>
  )
}

function StatusChip({ status, size }: { status: Exclude<RowStatus, null>; size: 'md' | 'xs' }): ReactElement {
  const view = STATUS_VIEW[status]
  return (
    <span className={`t3-thread-row__status-chip ${view.className}`}>
      <view.Icon aria-hidden className={`t3-icon--${size}`} />
      {view.label}
    </span>
  )
}

function RowAction({ label, onPress, flush, children }: { label: string; onPress: () => void; flush?: boolean; children: ReactNode }): ReactElement {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`ui-bare-btn t3-thread-row__action${flush ? ' t3-thread-row__action--flush' : ''}`}
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onPress()
      }}
    >
      {children}
    </button>
  )
}

const CONNECTION_DOT: Record<StreamState, StatusDotKind> = {
  open: 'ok',
  connecting: 'awaiting',
  reconnecting: 'awaiting'
}

const CONNECTION_LABEL: Record<StreamState, string> = {
  open: '已连接',
  connecting: '正在连接',
  reconnecting: '正在重连'
}

export function Sidebar({
  open,
  narrow,
  width,
  halfMode,
  layout,
  onToggleOpen,
  onToggleHalf,
  onToggleLayout,
  connection,
  connections,
  streamState,
  via,
  sessions,
  projects,
  runners,
  questions,
  activeSessionId,
  onSelectSession,
  onNewSession,
  onPinSession,
  onArchiveSession,
  onDeleteSession,
  onSessionMenu,
  onSearch,
  onOpenSettings,
  onOpenUsage,
  onSwitchConnection
}: SidebarProps): ReactElement {
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [archiveOpen, setArchiveOpen] = useState(false)

  const runningIds = useMemo(() => new Set(runners.filter((r) => r.running && r.sessionId).map((r) => r.sessionId!)), [runners])
  const askKind = useMemo(() => {
    const map = new Map<string, 'approval' | 'input'>()
    for (const item of questions) {
      if (!item.sessionId) continue
      if (item.approvalDigest) map.set(item.sessionId, 'approval')
      else if (!map.has(item.sessionId)) map.set(item.sessionId, 'input')
    }
    return map
  }, [questions])
  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects])

  const statusOf = (id: string): RowStatus => askKind.get(id) ?? (runningIds.has(id) ? 'working' : null)

  const projectInfoOf = (s: SessionListItem): { key: string; name: string } => {
    const proj = s.projectId ? projectMap.get(s.projectId) : undefined
    const key = s.projectId || s.cwdName || UNGROUPED
    const name = proj?.name || s.cwdName || '未归类'
    return { key, name }
  }

  const recency = (s: SessionListItem): number => s.lastActivityAt || s.updatedAt
  const titleText = (s: SessionListItem): string => s.title || '未命名会话'

  const q = query.trim().toLowerCase()
  const searching = q.length > 0
  const longPress = useLongPress()

  // 标题在本机即时筛，正文交给电脑搜：停手 300ms 再发，结果回来时搜索词已变就丢弃
  const [found, setFound] = useState<{ q: string; hits: SearchHit[] | null }>({ q: '', hits: [] })
  useEffect(() => {
    if (q.length < 2 || !onSearch) return undefined
    let current = true
    const timer = window.setTimeout(() => {
      onSearch(q).then(
        (res) => { if (current) setFound({ q, hits: res.hits ?? [] }) },
        () => { if (current) setFound({ q, hits: null }) }
      )
    }, 300)
    return () => { current = false; window.clearTimeout(timer) }
    // onSearch 每次渲染都是新函数，只跟着搜索词和当前电脑走
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, connection.id])
  const activeSessions = useMemo(
    () =>
      sessions
        .filter((s) => !s.archivedAt)
        .filter((s) => !q || (s.title || '').toLowerCase().includes(q) || (s.cwdName || '').toLowerCase().includes(q)),
    [sessions, q]
  )
  const archivedSessions = useMemo(
    () => sessions.filter((s) => !!s.archivedAt).sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0)),
    [sessions]
  )

  const pinned = useMemo(() => activeSessions.filter((s) => s.pinned).sort((a, b) => recency(b) - recency(a)), [activeSessions])
  const unpinned = useMemo(() => activeSessions.filter((s) => !s.pinned), [activeSessions])

  // 按项目分组：和桌面端一样，置顶的会话只在顶部卡片里出现，未归类放最后
  const groups = useMemo(() => {
    const map = new Map<string, { key: string; name: string; projectId?: string; items: SessionListItem[] }>()
    for (const s of unpinned) {
      const { key, name } = projectInfoOf(s)
      let g = map.get(key)
      if (!g) {
        g = { key, name, projectId: s.projectId, items: [] }
        map.set(key, g)
      }
      g.items.push(s)
    }
    return [...map.values()]
      .map((g) => ({ ...g, items: g.items.sort((a, b) => recency(b) - recency(a)) }))
      .sort((a, b) => Number(a.key === UNGROUPED) - Number(b.key === UNGROUPED))
  }, [unpinned, projectMap])

  // 平铺：和桌面端 flat 布局一样全部用卡片，要你处理的和运行中的排前面
  const flatItems = useMemo(() => {
    const weight = (s: SessionListItem): number => (askKind.has(s.id) ? 2 : runningIds.has(s.id) ? 1 : 0)
    return [...unpinned].sort((a, b) => weight(b) - weight(a) || recency(b) - recency(a))
  }, [unpinned, askKind, runningIds])

  const closeIfDrawer = (): void => {
    if (narrow && !halfMode) onToggleOpen()
  }

  const openSession = (id: string): void => {
    onSelectSession(id)
    closeIfDrawer()
  }

  const rowKeyDown = (id: string) => (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget) return
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    openSession(id)
  }

  const surfaceClass = (active: boolean, extra: string): string =>
    ['t3-g-sidebar-row t3-thread-row__surface', active ? 't3-thread-row__surface--active' : 't3-thread-row__surface--idle', extra]
      .filter(Boolean)
      .join(' ')

  const titleOf = (s: SessionListItem, emphasized: boolean, muted = false): ReactElement => (
    <span
      aria-hidden
      className={['t3-thread-row__title', emphasized && 't3-thread-row__title--emphasized', muted && 't3-thread-row__title--muted']
        .filter(Boolean)
        .join(' ')}
      dir="auto"
    >
      <span className="t3-thread-row__title-text">{titleText(s)}</span>
    </span>
  )

  const pinAction = (s: SessionListItem): ReactElement => (
    <RowAction label="置顶" onPress={() => onPinSession(s.id, true)}>
      <Pin aria-hidden className="t3-icon--xs" />
    </RowAction>
  )
  const archiveAction = (s: SessionListItem): ReactElement => (
    <RowAction label="归档" flush onPress={() => onArchiveSession(s.id, true)}>
      <Check aria-hidden className="t3-icon--sm" />
    </RowAction>
  )

  // 触屏没有悬停，当前会话那一行常驻「更多」，其余行长按
  const moreAction = (s: SessionListItem): ReactElement => (
    <span className="rw-row-more">
      <RowAction label="更多操作" flush onPress={() => onSessionMenu(s.id)}>
        <EllipsisVertical aria-hidden className="t3-icon--sm" />
      </RowAction>
    </span>
  )

  const rowSurfaceProps = (s: SessionListItem, active: boolean, testId: string, extra: string) => ({
    ...longPress(() => onSessionMenu(s.id)),
    role: 'treeitem',
    tabIndex: 0,
    'aria-current': active ? ('true' as const) : undefined,
    'aria-label': titleText(s),
    'data-testid': testId,
    className: surfaceClass(active, extra),
    onClick: () => openSession(s.id),
    onKeyDown: rowKeyDown(s.id)
  })

  // 卡片行：桌面端置顶区和平铺布局用的 t3-thread-row--card
  const renderCard = (s: SessionListItem, testId?: string): ReactElement => {
    const active = s.id === activeSessionId
    const status = statusOf(s.id)
    const { key, name } = projectInfoOf(s)
    return (
      <li key={s.id} className="t3-thread-row t3-thread-row--card" data-testid={testId}>
        <div {...rowSurfaceProps(s, active, 'sidebar-row-card', '')}>
          <span className="sr-only">{titleText(s)}</span>
          <div className="t3-thread-row__card t3-thread-row__card--bare">
            <div className="t3-thread-row__head">
              {key === UNGROUPED ? null : <ProjectFavicon projectKey={key} name={name} />}
              <span className="t3-thread-row__project">{name}</span>
              <span className="t3-g-sidebar-status-slot t3-thread-row__status-slot">
                <span className="t3-thread-row__status--passive t3-thread-row__status">
                  {status ? <StatusChip status={status} size="md" /> : <span className="t3-thread-row__time">{relativeTime(recency(s))}</span>}
                </span>
                <span className="t3-thread-row__actions">
                  {s.pinned ? null : pinAction(s)}
                  {archiveAction(s)}
                  {moreAction(s)}
                </span>
              </span>
            </div>
            <div className="t3-thread-row__title-row">
              {titleOf(s, true)}
              {s.pinned ? (
                <button
                  type="button"
                  aria-label="取消置顶"
                  title="取消置顶"
                  className="t3-g-unpin t3-thread-row__unpin"
                  onClick={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    onPinSession(s.id, false)
                  }}
                >
                  <Pin aria-hidden className="t3-icon--xs t3-thread-row__pin-icon" />
                  <PinOff aria-hidden className="t3-icon--xs t3-thread-row__unpin-icon" />
                </button>
              ) : null}
            </div>
          </div>
        </div>
      </li>
    )
  }

  // 项目文件夹里的一行：桌面端的 t3-thread-row--compact
  const renderFolderRow = (s: SessionListItem): ReactElement => {
    const active = s.id === activeSessionId
    const status = statusOf(s.id)
    return (
      <li key={s.id} className="t3-thread-row t3-thread-row--compact">
        <div {...rowSurfaceProps(s, active, 'sidebar-row-folder', 't3-thread-row__surface--inline t3-thread-row__surface--nested')}>
          <span className="sr-only">{titleText(s)}</span>
          <div className="t3-thread-row__line--flat">
            {titleOf(s, active || status !== null)}
            <span className="t3-thread-row__trailing">
              <span className="t3-thread-row__trailing-info t3-thread-row__trailing-info--fading">
                {status ? <StatusChip status={status} size="xs" /> : <span className="t3-thread-row__time">{relativeTime(recency(s))}</span>}
              </span>
              <span className="t3-thread-row__actions">
                {pinAction(s)}
                {archiveAction(s)}
                {moreAction(s)}
              </span>
            </span>
          </div>
        </div>
      </li>
    )
  }

  // 搜索结果和归档列表：桌面端的 slim 行，前面带项目图标
  const renderSlimRow = (s: SessionListItem, archived: boolean): ReactElement => {
    const active = s.id === activeSessionId
    const status = archived ? null : statusOf(s.id)
    const { key, name } = projectInfoOf(s)
    return (
      <li key={s.id} className="t3-thread-row">
        <div {...rowSurfaceProps(s, active, 'sidebar-row-slim', 't3-thread-row__surface--inline')}>
          <span className="sr-only">{titleText(s)}</span>
          <div className="t3-thread-row__line--flat">
            <span className={`t3-thread-row__favicon${active ? '' : ' t3-thread-row__favicon--dimmed'}`}>
              {key === UNGROUPED ? null : <ProjectFavicon projectKey={key} name={name} />}
            </span>
            {titleOf(s, active || status !== null, !active && status === null)}
            <span className="t3-thread-row__trailing">
              <span className="t3-thread-row__trailing-info t3-thread-row__trailing-info--fading">
                {status ? (
                  <StatusChip status={status} size="xs" />
                ) : (
                  <span className="t3-thread-row__time">{relativeTime(archived ? (s.archivedAt ?? recency(s)) : recency(s))}</span>
                )}
              </span>
              <span className="t3-thread-row__actions">
                {archived ? (
                  <>
                    <RowAction label="取消归档" onPress={() => onArchiveSession(s.id, false)}>
                      <Undo2 aria-hidden className="t3-icon--sm" />
                    </RowAction>
                    <RowAction
                      label="删除会话"
                      flush
                      onPress={() => {
                        if (window.confirm(`确定删除会话「${titleText(s)}」吗？`)) onDeleteSession(s.id)
                      }}
                    >
                      <Trash2 aria-hidden className="t3-icon--sm" />
                    </RowAction>
                  </>
                ) : (
                  <>
                    {s.pinned ? null : pinAction(s)}
                    {archiveAction(s)}
                  </>
                )}
                {moreAction(s)}
              </span>
            </span>
          </div>
        </div>
      </li>
    )
  }

  const pinnedSection = (cardTestId?: string): ReactElement[] =>
    pinned.length === 0
      ? []
      : [
          <li key="pinned-header" className="t3-marker t3-marker--boundary" data-testid="sidebar-pinned-header" />,
          ...pinned.map((s) => renderCard(s, cardTestId)),
          <li key="pinned-divider" className="t3-marker t3-marker--boundary t3-marker--resting" data-testid="sidebar-pinned-divider">
            <div aria-hidden className="t3-marker__divider" />
          </li>
        ]

  const renderFolder = (g: (typeof groups)[number]): ReactElement[] => {
    const isFolded = !!collapsed[g.key]
    const manageable = g.key !== UNGROUPED
    const ask = g.items.some((s) => askKind.has(s.id))
    const run = g.items.some((s) => runningIds.has(s.id))
    return [
      <li key={`folder-${g.key}`} data-testid="sidebar-project-folder" className="t3-folder">
        <button
          type="button"
          role="treeitem"
          aria-expanded={!isFolded}
          onClick={() => setCollapsed((prev) => ({ ...prev, [g.key]: !prev[g.key] }))}
          className="t3-folder__header t3-folder__header--expandable"
        >
          {manageable ? <ProjectFavicon projectKey={g.key} name={g.name} /> : null}
          <span className="t3-folder__name">{g.name}</span>
          {ask || run ? (
            <>
              <StatusDot kind={ask ? 'awaiting' : 'running'} />
              <span className="sr-only">{ask ? '有会话等你操作' : '有会话在运行'}</span>
            </>
          ) : null}
          {isFolded ? <span className="t3-folder__hidden-count">{g.items.length}</span> : null}
          <ChevronDownIcon aria-hidden className={`t3-icon--xs t3-chevron t3-folder__chevron${isFolded ? ' t3-chevron--collapsed' : ''}`} />
        </button>
        <span className="t3-folder__actions">
          <Btn
            variant="ghost"
            icon
            data-t3-btn
            className="t3-folder__action"
            aria-label={manageable ? `在「${g.name}」新建会话` : '新建会话'}
            title={manageable ? `在「${g.name}」新建会话` : '新建会话'}
            onClick={() => {
              onNewSession(g.projectId)
              closeIfDrawer()
            }}
          >
            <SquarePenIcon aria-hidden />
          </Btn>
        </span>
      </li>,
      ...(isFolded ? [] : g.items.map(renderFolderRow))
    ]
  }

  const bodyHits = found.q === q && found.hits ? found.hits.flatMap((hit) => {
    const session = sessions.find((s) => s.id === hit.sessionId)
    return session ? [{ hit, session }] : []
  }) : []
  const bodyNote = q.length < 2 || !onSearch ? '' : found.q !== q ? '正在搜索聊天正文…' : found.hits === null ? '聊天正文没搜成，请检查连接后重试。' : ''
  const highlight = (text: string): ReactNode => {
    const at = text.toLowerCase().indexOf(q)
    return at < 0 ? text : <>{text.slice(0, at)}<mark>{text.slice(at, at + q.length)}</mark>{text.slice(at + q.length)}</>
  }
  const renderHit = ({ hit, session }: (typeof bodyHits)[number]): ReactElement => (
    <li key={`hit-${hit.sessionId}`}>
      <button type="button" className="rw-hit" onClick={() => openSession(hit.sessionId)} data-testid="remote-search-hit">
        <span className="rw-hit-title">{titleText(session)}{session.archivedAt ? <small>已归档</small> : null}</span>
        <span className="rw-hit-text">{highlight(hit.snippet)}</span>
      </button>
    </li>
  )

  let listItems: ReactElement[]
  if (searching) listItems = [
    ...activeSessions.map((s) => renderSlimRow(s, false)),
    ...(bodyHits.length ? [<li key="hits-head" className="rw-hits-head">聊天正文</li>, ...bodyHits.map(renderHit)] : []),
    ...(bodyNote ? [<li key="hits-note" className="rw-hits-head" role="status">{bodyNote}</li>] : [])
  ]
  else if (layout === 'flat') listItems = [...pinnedSection('remote-flat-row'), ...flatItems.map((s) => renderCard(s, 'remote-flat-row'))]
  else listItems = [...pinnedSection(), ...groups.flatMap(renderFolder)]

  const sideClass = ['v3w-side', !open ? 'closed' : '', narrow ? (halfMode ? 'mobile-half' : 'mobile-wide') : ''].filter(Boolean).join(' ')
  const viaLabel = via === 'direct' ? pick('内网', 'Private network') : via === 'relay' ? pick('公网中继', 'Public relay') : ''
  const hostTitle = `${connection.computerName}${viaLabel ? ` · ${viaLabel}` : ''}`
  const connectionLabel = `${CONNECTION_LABEL[streamState]}${viaLabel ? ` · ${viaLabel}` : ''}`

  return (
    <aside
      className={sideClass}
      style={!narrow && open ? { width } : undefined}
      data-testid="remote-sidebar"
      data-layout={layout}
      data-density-scope="comfortable"
    >
      <div className="t3-sidebar-shell" data-slot="sidebar-wrapper" data-sidebar-state={open ? 'open' : 'closed'}>
        <div className="t3-sidebar-chrome">
          <div className="t3-sidebar-chrome__leading">
            <Btn variant="ghost" icon data-t3-btn aria-label="收起侧栏" title="收起侧栏" onClick={onToggleOpen} data-testid="remote-side-collapse">
              <PanelToggleIcon open />
            </Btn>
          </div>
          <div className="t3-sidebar-chrome__title">
            <span className="t3-sidebar-brand">
              <span className="t3-sidebar-brand__label">
                <BrandMark size={14} className="t3-sidebar-brand__mark" />
                <span className="t3-sidebar-brand__text">Inkstone</span>
              </span>
            </span>
          </div>
        </div>

        <div className="t3-sidebar-shell__header">
          <div className="t3-sidebar-header">
            <div className="t3-sidebar-search">
              <SearchIcon className="t3-icon--md" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索标题和正文"
                aria-label="搜索会话"
                className="t3-sidebar-search__input"
              />
              {searching ? (
                <Btn variant="ghost" size="sm" icon data-t3-btn className="t3-sidebar-search__clear" aria-label="清除搜索" onClick={() => setQuery('')}>
                  <XIcon className="t3-icon--xs" />
                </Btn>
              ) : null}
            </div>
            <div className="t3-sidebar-header__actions">
              <Btn
                variant="ghost"
                icon
                data-t3-btn
                className="t3-sidebar-icon-btn t3-sidebar-icon-btn--header"
                aria-label={layout === 'flat' ? '按项目分组' : '平铺显示'}
                title={layout === 'flat' ? '按项目分组' : '平铺显示'}
                onClick={onToggleLayout}
                data-testid="remote-side-layout-toggle"
              >
                {layout === 'flat' ? <FolderCog /> : <List />}
              </Btn>
              {narrow ? (
                <Btn
                  variant="ghost"
                  icon
                  data-t3-btn
                  className="t3-sidebar-icon-btn t3-sidebar-icon-btn--header"
                  data-active={halfMode ? 'true' : undefined}
                  aria-label={halfMode ? '恢复常规宽度' : '侧栏开半屏'}
                  title={halfMode ? '恢复常规宽度' : '侧栏开半屏'}
                  onClick={onToggleHalf}
                  data-testid="remote-side-half"
                >
                  <Columns2 />
                </Btn>
              ) : null}
              <Btn
                variant="ghost"
                icon
                data-t3-btn
                className="t3-sidebar-icon-btn t3-sidebar-icon-btn--header"
                aria-label="新建会话"
                title="新建会话"
                onClick={() => {
                  onNewSession()
                  closeIfDrawer()
                }}
                data-testid="remote-new-session"
              >
                <SquarePenIcon />
              </Btn>
            </div>
          </div>
        </div>

        <div className="t3-sidebar-shell__scroll" data-slot="sidebar-content">
          {listItems.length > 0 ? (
            <ul role="tree" aria-label="会话" className="t3-sidebar__list t3-sidebar__list--filled t3-sidebar-shell__threads">
              {listItems}
            </ul>
          ) : (
            <p className="t3-sidebar-shell__empty">{searching ? '没有找到匹配的会话。' : '还没有会话。开始聊一句，它就会出现在这里。'}</p>
          )}
        </div>

        {archiveOpen ? (
          <section className="t3-sidebar-archive" aria-label="已归档" data-testid="t3-sidebar-archive">
            <header className="t3-sidebar-archive__head">
              <span className="t3-sidebar-archive__title">已归档</span>
              <span className="t3-sidebar-archive__count">{archivedSessions.length}</span>
              <Btn variant="ghost" size="sm" icon data-t3-btn aria-label="收起已归档" onClick={() => setArchiveOpen(false)}>
                <X />
              </Btn>
            </header>
            {archivedSessions.length === 0 ? (
              <p className="t3-sidebar-shell__empty">没有归档的会话。</p>
            ) : (
              <ul className="t3-sidebar-archive__list" aria-label="已归档">
                {archivedSessions.map((s) => renderSlimRow(s, true))}
              </ul>
            )}
          </section>
        ) : null}

        <button
          type="button"
          className="t3-sidebar-archive-bar"
          aria-expanded={archiveOpen}
          data-testid="t3-sidebar-archive-bar"
          onClick={() => setArchiveOpen((v) => !v)}
        >
          <Archive aria-hidden className="t3-icon--xs" />
          <span className="t3-sidebar-archive-bar__label">已归档</span>
          <span className="t3-sidebar-archive-bar__count">{archivedSessions.length}</span>
          <ChevronDownIcon aria-hidden className={archiveOpen ? 't3-icon--xs t3-chevron' : 't3-icon--xs t3-chevron t3-chevron--collapsed'} />
        </button>

        <div className="t3-sidebar-footer" data-slot="sidebar-footer">
          <ul className="t3-sidebar-footer__menu">
            <li className="t3-sidebar-footer__item t3-sidebar-footer__item--user">
              <span className="ui-bare-btn t3-sidebar-user t3-sidebar-user--button rw-host" title={hostTitle}>
                <span className="t3-sidebar-user__avatar">
                  <span className="ui-avatar">{Array.from(connection.computerName.trim())[0]?.toLocaleUpperCase() ?? ''}</span>
                </span>
                <span className="t3-sidebar-user__name">{connection.computerName}</span>
                {connections.length > 1 ? (
                  <select className="rw-host-select" aria-label="切换电脑" value={connection.id} onChange={(e) => onSwitchConnection(e.target.value)}>
                    {connections.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.computerName}
                      </option>
                    ))}
                  </select>
                ) : null}
              </span>
            </li>
            <li className="t3-sidebar-footer__spacer" />
            {streamState === 'open' ? null : (
              // 和桌面端一样：连着的时候不显示，断开或重连时才出现一个状态点
              <li className="t3-sidebar-footer__item">
                <span role="status" aria-label={connectionLabel} title={connectionLabel} className="t3-sidebar-connection">
                  <StatusDot kind={CONNECTION_DOT[streamState]} />
                </span>
              </li>
            )}
            <li className="t3-sidebar-footer__item">
              <Btn
                variant="ghost"
                icon
                data-t3-btn
                className="t3-sidebar-icon-btn"
                aria-label="设置与推送"
                title="设置与推送"
                onClick={() => {
                  onOpenSettings()
                  if (narrow) onToggleOpen()
                }}
                data-testid="remote-open-settings"
              >
                <Settings />
              </Btn>
            </li>
            <li className="t3-sidebar-footer__item">
              <Btn
                variant="ghost"
                icon
                data-t3-btn
                className="t3-sidebar-icon-btn"
                aria-label="配额与用量"
                title="配额与用量"
                onClick={() => {
                  onOpenUsage()
                  if (narrow) onToggleOpen()
                }}
              >
                <Layers />
              </Btn>
            </li>
          </ul>
        </div>
      </div>
    </aside>
  )
}
