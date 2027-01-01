import { useEffect, useRef, useState, type PointerEvent, type ReactElement } from 'react'
import type { RemoteArtifact, RemoteInsight, RemoteJob, RemoteQuota, RemoteUsage, RemoteWorkflow } from '@shared/remote-protocol'
import type { Connection, RemoteClient, SubagentItem, RemoteBranch } from '../api/client'
import { PrivateText } from '@coss/private-mask'
import { SubagentDetail } from './SubagentDetail'
import { PatchSheet } from './PatchSheet'
import { ConfirmSheet } from './ActionSheet'
import { Settings } from './Settings'
import type { SidebarLayoutPref, ThemePref } from '../api/storage'
import { ArrowLeft } from '@icons'
import { CloseIcon, HalfSplitIcon, MaximizeIcon, RefreshIcon } from './Icons'

function formatPercent(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  const clamped = Math.max(0, Math.min(100, value))
  const rounded = clamped >= 10 ? Math.round(clamped * 10) / 10 : Math.round(clamped * 10) / 10
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1).replace(/\.0$/, '')}%`
}

function formatCompactTokens(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return ''
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, '')}K`
  return String(Math.round(value))
}

function formatCost(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '$0.00'
  if (value === 0) return '$0.00'
  if (value < 0.01) return `$${value.toFixed(4).replace(/0+$/, '')}`
  return `$${value.toFixed(2)}`
}

function formatCleanNum(value: number): string {
  if (!Number.isFinite(value)) return '0'
  if (Number.isInteger(value)) return String(value)
  return value.toFixed(1).replace(/\.0$/, '')
}

const RUN_STATUS: Record<string, string> = {
  starting: '正在启动', running: '运行中', stopping: '正在停止', done: '已完成', error: '出错', failed: '失败',
  cancelled: '已取消', stopped: '已停止', paused: '已暂停', interrupted: '已中断'
}
const statusLabel = (status: string): string => RUN_STATUS[status] ?? status

export type SidePanelTab = 'overview' | 'artifact' | 'activity' | 'branches' | 'usage' | 'settings' | 'host'
export type PanelSizeMode = 'normal' | 'half' | 'max'

interface SidePanelProps {
  detail: SubagentItem | null
  onDetail: (item: SubagentItem | null) => void
  signal: { current: (() => void) | null }
  connected: boolean
  tab: SidePanelTab
  onTabChange: (tab: SidePanelTab) => void
  sizeMode: PanelSizeMode
  width: number
  mobileHeightPct: number
  narrow: boolean
  /** 从手机首页打开：没有当前会话可看，只留设置和配额，整页显示 */
  standalone: boolean
  /** 手机横屏：右栏从右侧滑出盖在消息上，不再占下半屏 */
  slide?: boolean
  onCycleHalf: () => void
  onToggleMax: () => void
  onMobileHeightChange: (pct: number) => void
  onClose: () => void
  client: RemoteClient
  connection: Connection
  connections: readonly Connection[]
  sessionId: string | null
  artifact: RemoteArtifact | null
  theme: ThemePref
  onThemeChange: (pref: ThemePref) => void
  sidebarLayout?: SidebarLayoutPref
  onSidebarLayoutChange: (layout: SidebarLayoutPref) => void
  onSwitchConnection: (id: string) => void
  onAddDevice: () => void
  onUnpair: () => Promise<void>
}

export function SidePanel({
  detail, onDetail, signal, connected,
  tab,
  onTabChange,
  sizeMode,
  width,
  mobileHeightPct,
  narrow,
  standalone,
  slide = false,
  onCycleHalf,
  onToggleMax,
  onMobileHeightChange,
  onClose,
  client,
  connection,
  connections,
  sessionId,
  artifact,
  theme,
  onThemeChange,
  sidebarLayout,
  onSidebarLayoutChange,
  onSwitchConnection,
  onAddDevice,
  onUnpair
}: SidePanelProps): ReactElement {
  const [insight, setInsight] = useState<RemoteInsight | null>(null)
  const [artifactData, setArtifactData] = useState<{ mediaType: string; text?: string; dataUrl?: string } | null>(null)
  const [artifactErr, setArtifactErr] = useState('')
  const [subagents, setSubagents] = useState<SubagentItem[]>([])
  const [jobs, setJobs] = useState<RemoteJob[]>([])
  const [workflows, setWorkflows] = useState<RemoteWorkflow[]>([])
  const [branches, setBranches] = useState<{ current?: string; branches: RemoteBranch[] }>({ branches: [] })
  const [branchErr, setBranchErr] = useState('')
  const [quota, setQuota] = useState<RemoteQuota | null>(null)
  const [usage, setUsage] = useState<RemoteUsage | null>(null)

  // 异步结果回来时会话或连接可能已切走：对不上就丢弃
  const liveRef = useRef({ client, sessionId })
  liveRef.current = { client, sessionId }
  const isLive = (c: RemoteClient, sid: string | null): boolean => liveRef.current.client === c && liveRef.current.sessionId === sid

  useEffect(() => {
    if (tab !== 'overview' || !sessionId) return
    let current = true
    void client.insight(sessionId).then(
      (r) => { if (current) setInsight(r) },
      () => { if (current) setInsight(null) }
    )
    return () => { current = false }
  }, [tab, client, sessionId])

  useEffect(() => {
    if (tab !== 'artifact' || !sessionId || !artifact) return
    setArtifactData(null)
    setArtifactErr('')
    let current = true
    void client.fetchArtifact(sessionId, artifact.id).then(
      (res) => { if (current) setArtifactData(res) },
      (err) => { if (current) setArtifactErr(err instanceof Error ? err.message : String(err)) }
    )
    return () => { current = false }
  }, [tab, client, sessionId, artifact])

  const loadActivity = (): void => {
    if (!sessionId) return
    const live = (): boolean => isLive(client, sessionId)
    void Promise.all([
      client.subagents(sessionId).then((r) => { if (live()) setSubagents(r.runs ?? []) }, () => { if (live()) setSubagents([]) }),
      client.jobs(sessionId).then((r) => { if (live()) setJobs(r.jobs ?? []) }, () => { if (live()) setJobs([]) }),
      client.workflows(sessionId).then((r) => { if (live()) setWorkflows(r.workflows ?? []) }, () => { if (live()) setWorkflows([]) })
    ])
  }

  const [activityErr, setActivityErr] = useState('')
  const [confirm, setConfirm] = useState<{ title: string; text: string; action: string; onConfirm: () => void } | null>(null)
  const [patchOf, setPatchOf] = useState<{ runId: string; title: string } | null>(null)
  const runActivity = (action: Promise<unknown>): void => {
    const sid = sessionId
    setActivityErr('')
    void action.then(loadActivity, (err) => {
      if (isLive(client, sid)) setActivityErr(err instanceof Error ? err.message : String(err))
    })
  }

  useEffect(() => {
    setActivityErr('')
    setPatchOf(null)
    setConfirm(null)
  }, [client, sessionId])

  useEffect(() => {
    let current = true
    if (tab === 'activity') loadActivity()
    if (tab === 'branches' && sessionId) {
      setBranchErr('')
      void client.branches(sessionId).then(
        (r) => { if (current) setBranches(r) },
        (err) => {
          if (!current) return
          setBranches({ branches: [] })
          setBranchErr(err instanceof Error ? err.message : String(err))
        }
      )
    }
    if (tab === 'usage') {
      void client.quota().then((r) => { if (current) setQuota(r) }, () => { if (current) setQuota(null) })
      void client.usage('7d').then((r) => { if (current) setUsage(r) }, () => { if (current) setUsage(null) })
    }
    return () => { current = false }
  }, [tab, client, sessionId])

  const onDragHandleDown = (e: PointerEvent<HTMLDivElement>): void => {
    if (!narrow || slide) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const onMove = (ev: globalThis.PointerEvent): void => {
      const vh = window.innerHeight || 800
      const pct = Math.round(((vh - ev.clientY) / vh) * 100)
      onMobileHeightChange(Math.max(28, Math.min(92, pct)))
    }
    const onUp = (ev: globalThis.PointerEvent): void => {
      // 拖到屏幕下沿就是要收起
      if (ev.clientY > (window.innerHeight || 800) * 0.86) onClose()
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const panelClass = [
    'v3w-panel',
    sizeMode === 'max' ? 'maximized' : '',
    slide && sizeMode !== 'max' ? 'slide' : '',
    narrow && !slide && sizeMode !== 'max' ? 'mobile-half' : ''
  ].filter(Boolean).join(' ')

  const panelStyle =
    sizeMode === 'max'
      ? undefined
      : slide
        ? undefined
        : narrow
          ? { height: `${mobileHeightPct}dvh` }
        : { width }

  return (
    <aside className={panelClass} style={panelStyle} data-standalone={standalone || undefined} data-testid="remote-side-panel">
      {slide || standalone ? null : <div className="v3w-panel-dragbar" onPointerDown={onDragHandleDown} title="上下拖动调节高度" />}

      {standalone ? (
        <header className="rw-bar">
          <button type="button" className="rw-round" aria-label="返回" onClick={() => (tab === 'usage' || tab === 'host' ? onTabChange('settings') : onClose())} data-testid="remote-panel-close"><ArrowLeft size={20} /></button>
          <h1>{tab === 'usage' ? '配额' : tab === 'host' ? '电脑端全局设置' : '设置'}</h1>
        </header>
      ) : (
        <div className="v3w-panel-head">
          <div className="v3w-panel-tabs">
            <button type="button" className={`v3w-tab${tab === 'overview' ? ' active' : ''}`} onClick={() => onTabChange('overview')}>概览</button>
            {artifact ? (
              <button type="button" className={`v3w-tab${tab === 'artifact' ? ' active' : ''}`} onClick={() => onTabChange('artifact')}>成果</button>
            ) : null}
            <button type="button" className={`v3w-tab${tab === 'activity' ? ' active' : ''}`} onClick={() => onTabChange('activity')}>活动</button>
            <button type="button" className={`v3w-tab${tab === 'branches' ? ' active' : ''}`} onClick={() => onTabChange('branches')}>分支</button>
            <button type="button" className={`v3w-tab${tab === 'usage' ? ' active' : ''}`} onClick={() => onTabChange('usage')}>配额</button>
            <button type="button" className={`v3w-tab${tab === 'settings' || tab === 'host' ? ' active' : ''}`} onClick={() => onTabChange('settings')}>设置</button>
          </div>
          <div className="v3w-panel-controls">
            {narrow ? null : (
              <button
                type="button"
                className={`v3w-icon-btn${sizeMode === 'half' ? ' active' : ''}`}
                title={sizeMode === 'half' ? '恢复常规宽度' : '半屏（50%）'}
                onClick={onCycleHalf}
                data-testid="remote-panel-half"
              >
                <HalfSplitIcon size={14} />
              </button>
            )}
            <button
              type="button"
              className={`v3w-icon-btn${sizeMode === 'max' ? ' active' : ''}`}
              title={sizeMode === 'max' ? '退出全屏' : '全屏'}
              onClick={onToggleMax}
              data-testid="remote-panel-max"
            >
              <MaximizeIcon size={14} />
            </button>
            <button type="button" className="v3w-icon-btn" onClick={onClose} title="关闭" data-testid="remote-panel-close">
              <CloseIcon size={15} />
            </button>
          </div>
        </div>
      )}

      <div className="v3w-panel-body">
        {tab === 'overview' ? (
          <>
            <div className="v3w-section">
              <div className="v3w-section-head">
                <span>环境</span>
                <button type="button" className="v3w-icon-btn" aria-label="刷新概览" onClick={() => sessionId && void client.insight(sessionId).then(setInsight, () => undefined)}>
                  <RefreshIcon size={13} />
                </button>
              </div>
              <div className="v3w-kv-row">
                <span className="v3w-muted">分支</span>
                <span>{insight?.changes?.branch || '—'}</span>
              </div>
              <div className="v3w-kv-row">
                <span className="v3w-muted">上下文</span>
                <span data-testid="remote-context-percent" style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {insight?.stats?.context?.percent != null ? (
                    <>
                      {formatPercent(insight.stats.context.percent)}
                      {insight.stats.context.tokens != null && insight.stats.context.window > 0 ? (
                        <span className="v3w-muted" style={{ marginLeft: 6 }}>
                          {formatCompactTokens(insight.stats.context.tokens)} / {formatCompactTokens(insight.stats.context.window)}
                        </span>
                      ) : null}
                    </>
                  ) : '—'}
                </span>
              </div>
            </div>

            <div className="v3w-section">
              <div className="v3w-section-head">
                <span>会话统计</span>
                {insight?.stats ? <span className="v3w-muted">{insight.stats.messages} 条 · {insight.stats.toolCalls} 步</span> : null}
              </div>
              <div className="v3w-stat-grid">
                <div>
                  <div className="v3w-stat-label">费用</div>
                  <div className="v3w-stat-val">{formatCost(insight?.stats?.cost)}</div>
                </div>
                <div>
                  <div className="v3w-stat-label">Tokens</div>
                  <div className="v3w-stat-val">{(insight?.stats?.tokens ?? 0).toLocaleString()}</div>
                </div>
              </div>
            </div>

            <div className="v3w-section">
              <div className="v3w-section-head">
                <span>本会话改动</span>
                {insight?.changes ? (
                  <span>
                    <span className="v3w-diff-add">+{insight.changes.added}</span>{' '}
                    <span className="v3w-diff-del">-{insight.changes.removed}</span>
                  </span>
                ) : null}
              </div>
              {insight?.changes?.files?.length ? (
                insight.changes.files.map((f) => (
                  <div key={f.path} className="v3w-kv-row">
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>{f.path}</span>
                    <span style={{ flexShrink: 0 }}>
                      {f.added ? <span className="v3w-diff-add">+{f.added}</span> : null}{' '}
                      {f.removed ? <span className="v3w-diff-del">-{f.removed}</span> : null}
                    </span>
                  </div>
                ))
              ) : (
                <div className="v3w-muted">当前工作区暂无改动</div>
              )}
            </div>
          </>
        ) : null}

        {tab === 'artifact' && artifact ? (
          <div className="v3w-section" style={{ flex: 1, borderBottom: 'none' }}>
            <div className="v3w-section-head">
              <span>{artifact.filename}</span>
              <span className="v3w-muted">{artifact.kind}</span>
            </div>
            {artifactErr ? <div className="v3w-msg-error">{artifactErr}</div> : null}
            {!artifactData && !artifactErr ? <div className="v3w-muted">加载中…</div> : null}
            {artifactData?.dataUrl ? (
              <img src={artifactData.dataUrl} alt={artifact.filename} style={{ maxWidth: '100%', borderRadius: 8 }} />
            ) : null}
            {artifactData?.text !== undefined && artifactData.mediaType.includes('html') ? (
              <iframe
                title={artifact.filename}
                sandbox="allow-scripts"
                srcDoc={artifactData.text}
                style={{ width: '100%', minHeight: 360, flex: 1, border: '1px solid var(--line)', borderRadius: 8, background: '#fff' }}
              />
            ) : artifactData?.text !== undefined ? (
              <pre style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12, overflow: 'auto' }}>{artifactData.text}</pre>
            ) : null}
          </div>
        ) : null}

        {tab === 'activity' ? (
          <>
            <div className="v3w-section">
              <div className="v3w-section-head">
                <span>子 Agent（{subagents.length}）</span>
                <button type="button" className="v3w-icon-btn" aria-label="刷新活动" onClick={loadActivity}><RefreshIcon size={13} /></button>
              </div>
              {activityErr ? <div className="v3w-msg-error" role="alert">{activityErr}</div> : null}
              {subagents.length === 0 ? <div className="v3w-muted">当前会话没有子 Agent</div> : subagents.map((sa) => (
                <div key={sa.runId} style={{ display: 'flex', flexDirection: 'column', gap: 5, paddingTop: 6, borderTop: '1px solid var(--line)' }}>
                  <button type="button" className="v3w-kv-row rw-run-link" onClick={() => onDetail(sa)}
                    aria-label={`查看详情：${sa.title || sa.role || '子 Agent'}，${statusLabel(sa.status)}`}>
                    <strong>{sa.title || sa.role || '子 Agent'}</strong>
                    <span className="v3w-muted">{statusLabel(sa.status)} ›</span>
                  </button>
                  {sa.task && sa.task !== sa.title ? <div className="v3w-muted">{sa.task}</div> : null}
                  {sa.diff ? <div className="v3w-muted">{sa.diff.files} 文件 · +{sa.diff.additions} / -{sa.diff.deletions}</div> : null}
                  {(() => {
                    const live = sa.status === 'running' || sa.status === 'starting'
                    // 旧电脑端不下发 canMerge/canDiscard，退回原 review === 'pending' 判断
                    const hasFlags = sa.canMerge !== undefined || sa.canDiscard !== undefined
                    const canMerge = !live && (hasFlags ? Boolean(sa.canMerge) : sa.review === 'pending')
                    const canDiscard = !live && (hasFlags ? Boolean(sa.canDiscard) : sa.review === 'pending')
                    return (
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {sa.diff && sa.diff.files > 0 ? (
                          <button type="button" className="v3w-btn sm" onClick={() => setPatchOf({ runId: sa.runId, title: sa.title || '子 Agent 的改动' })} data-testid="remote-view-patch">查看改动</button>
                        ) : null}
                        {live && sessionId ? (
                          <button type="button" className="v3w-btn danger sm" onClick={() => runActivity(client.stopSubagent(sessionId, sa.runId))}>停止</button>
                        ) : null}
                        {canMerge && sessionId ? (
                          <button type="button" className="v3w-btn primary sm" onClick={() => setConfirm({
                            title: '合并改动', action: '合并',
                            text: `把「${sa.title || sa.runId}」的改动合并到当前工作区？`,
                            onConfirm: () => runActivity(client.reviewSubagent(sessionId, sa.runId, 'merge'))
                          })}>合并改动</button>
                        ) : null}
                        {canDiscard && sessionId ? (
                          <button type="button" className="v3w-btn danger sm" onClick={() => { if (window.confirm('确定放弃这个子 Agent 的改动吗？放弃后无法找回。')) runActivity(client.reviewSubagent(sessionId, sa.runId, 'discard')) }}>放弃</button>
                        ) : null}
                      </div>
                    )
                  })()}
                </div>
              ))}
            </div>

            <div className="v3w-section">
              <div className="v3w-section-head">后台终端任务（{jobs.length}）</div>
              {jobs.length === 0 ? <div className="v3w-muted">暂无后台任务</div> : jobs.map((job) => (
                <div key={job.id} className="v3w-kv-row" style={{ paddingTop: 6, borderTop: '1px solid var(--line)' }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{job.command}</div>
                    <div className="v3w-muted">{statusLabel(job.state)}</div>
                  </div>
                  {job.live && (job.state === 'running' || job.state === 'timeout') && sessionId ? (
                    <button type="button" className="v3w-btn danger sm" onClick={() => void client.stopJob(sessionId, job.id).then(loadActivity)}>停止</button>
                  ) : null}
                </div>
              ))}
            </div>

            {workflows.length > 0 ? (
              <div className="v3w-section">
                <div className="v3w-section-head">工作流（{workflows.length}）</div>
                {workflows.map((wf) => (
                  <div key={wf.id} style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 6, borderTop: '1px solid var(--line)' }}>
                    <div className="v3w-kv-row">
                      <strong>{wf.name}</strong>
                      <span className="v3w-muted">{statusLabel(wf.status)} · {wf.progress.done}/{wf.progress.total}</span>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      {wf.canPause && sessionId ? <button type="button" className="v3w-btn sm" onClick={() => void client.workflowControl(sessionId, wf.id, 'pause').then(loadActivity)}>暂停</button> : null}
                      {wf.canResume && sessionId ? <button type="button" className="v3w-btn sm" onClick={() => void client.workflowControl(sessionId, wf.id, 'resume').then(loadActivity)}>继续</button> : null}
                      {wf.canStop && sessionId ? <button type="button" className="v3w-btn danger sm" onClick={() => void client.workflowControl(sessionId, wf.id, 'stop').then(loadActivity)}>停止</button> : null}
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </>
        ) : null}

        {tab === 'branches' ? (
          <div className="v3w-section">
            <div className="v3w-section-head">Git 分支</div>
            {branches.current ? <div className="v3w-muted">当前分支：{branches.current}</div> : null}
            {branchErr ? <div className="v3w-muted" role="alert">{branchErr}</div> : null}
            {branches.branches.length === 0 ? (
              <div className="v3w-muted">当前目录不是 Git 仓库或无其他分支</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {branches.branches.map((b) => {
                  const isCurrent = b.name === branches.current
                  return (
                    <button
                      key={b.name}
                      type="button"
                      className={`v3w-btn sm rw-branch${isCurrent ? ' primary' : ''}`}
                      style={{ justifyContent: 'space-between' }}
                      aria-current={isCurrent || undefined}
                      disabled={isCurrent || b.busy === true || !sessionId}
                      title={b.busy ? '这个分支已在别的工作树检出' : undefined}
                      onClick={() => {
                        if (!sessionId) return
                        setConfirm({
                          title: '切换分支', action: '切换', text: `把电脑上的工作区切换到「${b.name}」？`,
                          onConfirm: () => {
                            setBranchErr('')
                            void client.switchBranch(sessionId, b.name).then(
                              () => { if (isLive(client, sessionId)) setBranches(prev => ({ ...prev, current: b.name })) },
                              err => { if (isLive(client, sessionId)) setBranchErr(err instanceof Error ? err.message : String(err)) }
                            )
                          }
                        })
                      }}
                    >
                      <span>{b.name}</span>
                      {isCurrent ? <span>当前</span> : b.busy ? <span>已在别处检出</span> : null}
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        ) : null}

        {tab === 'usage' ? (
          <>
            <div className="v3w-section">
              <div className="v3w-section-head">近 7 天用量</div>
              {usage ? (
                <div className="v3w-stat-grid">
                  <div><div className="v3w-stat-label">会话</div><div className="v3w-stat-val">{usage.sessions}</div></div>
                  <div><div className="v3w-stat-label">消息</div><div className="v3w-stat-val">{usage.messages}</div></div>
                  <div><div className="v3w-stat-label">Tokens</div><div className="v3w-stat-val">{usage.tokens.toLocaleString()}</div></div>
                  <div><div className="v3w-stat-label">估算费用</div><div className="v3w-stat-val">{formatCost(usage.cost)}</div></div>
                </div>
              ) : <div className="v3w-muted">暂无用量数据</div>}
            </div>
            <div className="v3w-section">
              <div className="v3w-section-head">订阅配额</div>
              {quota?.cards?.length ? quota.cards.map((card) => (
                <div key={card.key} style={{ paddingTop: 6, borderTop: '1px solid var(--line)' }}>
                  <div style={{ fontWeight: 500, fontSize: 12.5 }}>{card.title.includes('@') ? <PrivateText value={card.title} showLabel="显示邮箱" hideLabel="隐藏邮箱" /> : card.title}</div>
                  {card.windows.map((w, i) => (
                    <div key={i} className="v3w-muted">{w.label}：{formatCleanNum(w.used)} / {formatCleanNum(w.total)}</div>
                  ))}
                  {card.balance ? <div className="v3w-muted">{card.balance.label}：{card.balance.amount === null ? '余额未提供' : `${card.balance.amount} ${card.balance.currency}`}</div> : null}
                </div>
              )) : <div className="v3w-muted">暂无配额信息</div>}
            </div>
          </>
        ) : null}

        {tab === 'settings' || tab === 'host' ? (
          <Settings host={tab === 'host'} onHost={open => onTabChange(open ? 'host' : 'settings')} client={client} connection={connection} connections={connections} theme={theme} onThemeChange={onThemeChange}
            sidebarLayout={narrow ? undefined : sidebarLayout} onSidebarLayoutChange={onSidebarLayoutChange}
            onSwitchConnection={onSwitchConnection} onAddDevice={onAddDevice} onUnpair={onUnpair} onUsage={standalone ? () => onTabChange('usage') : undefined} />
        ) : null}
      </div>
      {confirm ? <ConfirmSheet {...confirm} danger={false} onClose={() => setConfirm(null)} /> : null}
      {detail && sessionId && tab === 'activity' ? (
        <SubagentDetail client={client} sessionId={sessionId} run={detail} connected={connected}
          signal={signal} label={statusLabel} onBack={() => onDetail(null)}
          onStatus={status => {
            setSubagents(list => list.map(sa => sa.runId === detail.runId ? { ...sa, status } : sa))
            loadActivity()
          }} />
      ) : null}
      {patchOf && sessionId ? <PatchSheet client={client} sessionId={sessionId} runId={patchOf.runId} title={patchOf.title} onClose={() => setPatchOf(null)} /> : null}
    </aside>
  )
}
