import { useMemo, useState, type ReactElement } from 'react'
import { hashedProjectTone, projectMonogram } from '@shared/project-monogram'
import type { Connection, ProjectItem, RunnerItem, SessionListItem, StreamState } from '../api/client'
import type { SidebarLayoutPref } from '../api/storage'
import type { RemotePendingQuestion } from '@shared/remote-protocol'
import {
  BrandIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EditNewIcon,
  FoldersIcon,
  HalfSplitIcon,
  LayersIcon,
  ListFlatIcon,
  PanelLeftIcon,
  PinIcon,
  SearchIcon,
  SettingsIcon,
  TrashIcon
} from './Icons'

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
  onDeleteSession: (id: string) => void
  onOpenSettings: () => void
  onOpenUsage: () => void
  onSwitchConnection: (id: string) => void
}

function relativeTime(ts: number): string {
  if (!ts) return ''
  const diff = Math.max(0, Date.now() - ts)
  const mins = Math.floor(diff / 60_000)
  if (mins < 1) return '<1m'
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d`
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()}`
}

function toneClass(key: string): string {
  return `tone-${(hashedProjectTone(key) - 1) % 4}`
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
  onDeleteSession,
  onOpenSettings,
  onOpenUsage,
  onSwitchConnection
}: SidebarProps): ReactElement {
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [showArchived, setShowArchived] = useState(false)

  const runningIds = useMemo(() => new Set(runners.filter((r) => r.running && r.sessionId).map((r) => r.sessionId!)), [runners])
  const askIds = useMemo(() => new Set(questions.map((q) => q.sessionId).filter((id): id is string => !!id)), [questions])
  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects])

  const projectInfoOf = (s: SessionListItem): { key: string; name: string } => {
    const proj = s.projectId ? projectMap.get(s.projectId) : undefined
    const key = s.projectId || s.cwdName || '__general__'
    const name = proj?.name || s.cwdName || '未分组'
    return { key, name }
  }

  const q = query.trim().toLowerCase()
  const activeSessions = useMemo(
    () =>
      sessions
        .filter((s) => !s.archivedAt)
        .filter((s) => !q || (s.title || '').toLowerCase().includes(q) || (s.cwdName || '').toLowerCase().includes(q)),
    [sessions, q]
  )
  const archivedSessions = useMemo(
    () =>
      sessions
        .filter((s) => !!s.archivedAt)
        .filter((s) => !q || (s.title || '').toLowerCase().includes(q) || (s.cwdName || '').toLowerCase().includes(q)),
    [sessions, q]
  )

  // Grouped mode (by project)
  const groups = useMemo(() => {
    const map = new Map<string, { key: string; name: string; projectId?: string; items: SessionListItem[] }>()
    for (const s of activeSessions) {
      const { key, name } = projectInfoOf(s)
      let g = map.get(key)
      if (!g) {
        g = { key, name, projectId: s.projectId, items: [] }
        map.set(key, g)
      }
      g.items.push(s)
    }
    return [...map.values()].map((g) => ({
      ...g,
      items: g.items.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || (b.lastActivityAt || b.updatedAt) - (a.lastActivityAt || a.updatedAt))
    }))
  }, [activeSessions, projectMap])

  // Flat mode (desktop V3 flat shelves: attention/running -> pinned -> recent by time)
  const flatItems = useMemo(() => {
    return [...activeSessions].sort((a, b) => {
      const aUrgent = askIds.has(a.id) ? 3 : runningIds.has(a.id) ? 2 : a.pinned ? 1 : 0
      const bUrgent = askIds.has(b.id) ? 3 : runningIds.has(b.id) ? 2 : b.pinned ? 1 : 0
      if (aUrgent !== bUrgent) return bUrgent - aUrgent
      return (b.lastActivityAt || b.updatedAt) - (a.lastActivityAt || a.updatedAt)
    })
  }, [activeSessions, askIds, runningIds])

  const renderGroupedRow = (s: SessionListItem): ReactElement => {
    const active = s.id === activeSessionId
    const isRunning = runningIds.has(s.id)
    const hasAsk = askIds.has(s.id)
    return (
      <div key={s.id} className={`v3w-sess-row${active ? ' active' : ''}`}>
        <button
          type="button"
          className="v3w-sess-btn"
          onClick={() => {
            onSelectSession(s.id)
            if (narrow && !halfMode) onToggleOpen()
          }}
        >
          {hasAsk ? (
            <span className="v3w-dot ask" title="等待确认" />
          ) : isRunning ? (
            <span className="v3w-dot run" title="运行中" />
          ) : null}
          <span className="v3w-sess-title">{s.title || '未命名会话'}</span>
        </button>
        <span className="v3w-sess-time">{relativeTime(s.lastActivityAt || s.updatedAt)}</span>
        <span className="v3w-sess-actions">
          <button
            type="button"
            className="v3w-icon-btn"
            style={{ width: 22, height: 22 }}
            title={s.pinned ? '取消置顶' : '置顶'}
            onClick={() => onPinSession(s.id, !s.pinned)}
          >
            <PinIcon size={12} />
          </button>
          <button
            type="button"
            className="v3w-icon-btn"
            style={{ width: 22, height: 22 }}
            title="删除会话"
            onClick={() => {
              if (window.confirm(`确定删除会话「${s.title || '未命名会话'}」吗？`)) onDeleteSession(s.id)
            }}
          >
            <TrashIcon size={12} />
          </button>
        </span>
      </div>
    )
  }

  const renderFlatCard = (s: SessionListItem): ReactElement => {
    const active = s.id === activeSessionId
    const isRunning = runningIds.has(s.id)
    const hasAsk = askIds.has(s.id)
    const { key, name } = projectInfoOf(s)
    return (
      <div key={s.id} className={`v3w-flat-card${active ? ' active' : ''}`} data-testid="remote-flat-row">
        <button
          type="button"
          className="v3w-flat-btn"
          onClick={() => {
            onSelectSession(s.id)
            if (narrow && !halfMode) onToggleOpen()
          }}
        >
          <div className="v3w-flat-top">
            <span className={`v3w-proj-badge ${toneClass(key)}`}>{projectMonogram(name)}</span>
            <span className="v3w-flat-proj">{name}</span>
            {hasAsk ? <span className="v3w-flat-tag ask">待确认</span> : isRunning ? <span className="v3w-flat-tag run">运行中</span> : s.pinned ? <span className="v3w-flat-tag">置顶</span> : null}
            <span className="v3w-sess-time" style={{ marginLeft: 'auto' }}>{relativeTime(s.lastActivityAt || s.updatedAt)}</span>
          </div>
          <div className="v3w-flat-title">{s.title || '未命名会话'}</div>
        </button>
      </div>
    )
  }

  const sideClass = [
    'v3w-side',
    !open ? 'closed' : '',
    narrow ? (halfMode ? 'mobile-half' : 'mobile-wide') : ''
  ].filter(Boolean).join(' ')

  return (
    <aside
      className={sideClass}
      style={!narrow && open ? { width } : undefined}
      data-testid="remote-sidebar"
      data-layout={layout}
    >
      <div className="v3w-side-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
          <button type="button" className="v3w-icon-btn" title="收起左栏" onClick={onToggleOpen} data-testid="remote-side-collapse">
            <PanelLeftIcon size={15} open />
          </button>
          <span className="v3w-side-brand">
            <BrandIcon size={14} />
            <span>Inkstone</span>
          </span>
        </div>
        <button
          type="button"
          className={`v3w-icon-btn${halfMode ? ' active' : ''}`}
          title={halfMode ? '恢复常规宽度' : '左栏开半屏（50%）'}
          onClick={onToggleHalf}
          data-testid="remote-side-half"
        >
          <HalfSplitIcon size={14} />
        </button>
      </div>

      <div className="v3w-side-search">
        <label className="v3w-search-field">
          <SearchIcon size={13} />
          <input
            type="search"
            placeholder="搜索"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <button
          type="button"
          className={`v3w-icon-btn${layout === 'flat' ? ' active' : ''}`}
          title={layout === 'flat' ? '切换为按项目分组' : '切换为平铺模式'}
          onClick={onToggleLayout}
          data-testid="remote-side-layout-toggle"
        >
          {layout === 'flat' ? <FoldersIcon size={14} /> : <ListFlatIcon size={14} />}
        </button>
        <button
          type="button"
          className="v3w-icon-btn"
          title="新建会话"
          onClick={() => {
            onNewSession()
            if (narrow && !halfMode) onToggleOpen()
          }}
          data-testid="remote-new-session"
        >
          <EditNewIcon size={15} />
        </button>
      </div>

      <div className="v3w-side-list">
        {activeSessions.length === 0 ? (
          <div className="v3w-muted" style={{ padding: '12px 8px' }}>暂无会话</div>
        ) : layout === 'flat' ? (
          <div className="v3w-flat-list">
            {flatItems.map(renderFlatCard)}
          </div>
        ) : (
          groups.map((g) => {
            const isFolded = !!collapsed[g.key]
            return (
              <div key={g.key} style={{ marginBottom: 6 }}>
                <button
                  type="button"
                  className="v3w-proj-head"
                  onClick={() => setCollapsed((prev) => ({ ...prev, [g.key]: !prev[g.key] }))}
                >
                  <span className={`v3w-proj-badge ${toneClass(g.key)}`}>{projectMonogram(g.name)}</span>
                  <span className="v3w-proj-name">{g.name}</span>
                  <span className="v3w-proj-count">{g.items.length}</span>
                  {isFolded ? <ChevronRightIcon size={13} /> : <ChevronDownIcon size={13} />}
                </button>
                {!isFolded ? g.items.map(renderGroupedRow) : null}
              </div>
            )
          })
        )}
      </div>

      {archivedSessions.length > 0 ? (
        <div className="v3w-side-archive">
          <button
            type="button"
            className="v3w-proj-head"
            style={{ padding: '4px 6px' }}
            onClick={() => setShowArchived((v) => !v)}
          >
            <span className="v3w-proj-name" style={{ color: 'var(--fg3)', fontWeight: 400 }}>已归档</span>
            <span className="v3w-proj-count">{archivedSessions.length}</span>
            {showArchived ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
          </button>
          {showArchived ? (
            <div style={{ maxHeight: 160, overflowY: 'auto', paddingTop: 2 }}>
              {archivedSessions.map(renderGroupedRow)}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="v3w-side-foot">
        <div className="v3w-host-chip" title={`${connection.computerName}${via === 'direct' ? ' · 直连' : via === 'relay' ? ' · 中继' : ''}`}>
          <span className={`v3w-dot ${streamState}`} />
          {connections.length > 1 ? (
            <select
              className="v3w-inline-select"
              style={{ padding: 0, maxWidth: '100%', flex: 1 }}
              value={connection.id}
              onChange={(e) => onSwitchConnection(e.target.value)}
            >
              {connections.map((c) => (
                <option key={c.id} value={c.id}>{c.computerName}</option>
              ))}
            </select>
          ) : (
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
              {connection.computerName}
            </span>
          )}
          <span className="v3w-muted" style={{ fontSize: 10.5 }}>
            {via === 'direct' ? '直连' : via === 'relay' ? '中继' : ''}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          <button type="button" className="v3w-icon-btn" title="设置与推送" onClick={() => { onOpenSettings(); if (narrow) onToggleOpen() }} data-testid="remote-open-settings">
            <SettingsIcon size={15} />
          </button>
          <button type="button" className="v3w-icon-btn" title="配额与用量" onClick={() => { onOpenUsage(); if (narrow) onToggleOpen() }}>
            <LayersIcon size={15} />
          </button>
        </div>
      </div>
    </aside>
  )
}
