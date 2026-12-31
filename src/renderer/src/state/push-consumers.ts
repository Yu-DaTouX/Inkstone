import { savedSpeed, withSessionSpeed } from '../../../shared/fast-mode'
import type { AppSettings, MainPush, SoundEvent } from '../../../shared/ipc'
import type { MessageKey, TVars } from '../i18n'
import type { Notice, Store } from './store'
import { releaseResource } from './resource-owners'
import { useCloseAsk } from '../features/window/close-ask'
import { pollModelsUntilChanged } from './model-refresh-poll'
import { isNativeMcpActionResult, isNativeMcpSignInPrompt, isNativeMcpStatus } from '../lib/native-mcp-status'
import { forgetTerminalRequest } from '../features/terminal/terminal-requests'
import { forgetTerminalActivity, noteTerminalAgent } from '../features/terminal/terminal-agent-activity'
import { useTerminalJobs } from './terminal-jobs'
import { browserResourceKey } from '../features/browser/ownership'
import { useWorkflows } from './workflows'
import { dropAskDraft } from '../features/session/ask-drafts'
import { useLateQuestions } from '../features/session/late-question'
import { advanceWorktreeLaunch } from './worktree-setups'
import { mergeSubagentRunPush } from '../../../shared/subagent-push'
import { clearedUsageOf, mergeClearedUsage } from '../../../shared/subagent-usage'

export interface PushContext {
  get(): Store
  set(patch: Partial<Store>): void
  alertAttention(settings: AppSettings | null, event: SoundEvent, body?: string, title?: string, source?: null, sessionId?: string, requestId?: string): void
  pushNotice(list: Notice[], type: Notice['type'], text: string, id?: string, sessionScoped?: boolean | string): Notice[]
  applyBrowserVisibility(): void
  revealBrowser(): void
  syncPaneBrowser(sessionId: string, agentArrived: boolean): void
  revealTerminal(owner: string, terminalId: string): void
  resyncSubagents(): void
  t(key: MessageKey, vars?: TVars): string
}

const MAX_BROWSER_STATES = 50

export function withBrowserState(states: Store['browserStates'], sessionId: string, state: Store['browserState']): Store['browserStates'] {
  const next: Store['browserStates'] = { ...states }
  delete next[sessionId]
  next[sessionId] = state
  let excess = Object.keys(next).length - MAX_BROWSER_STATES
  for (const key of Object.keys(next)) {
    if (excess <= 0) break
    if (key === sessionId || next[key].open) continue
    delete next[key]
    excess--
  }
  for (const key of Object.keys(next)) {
    if (excess <= 0) break
    if (key === sessionId) continue
    delete next[key]
    excess--
  }
  return next
}

const RESTORE_NOTICE_PREFIX = 'session-restore'

function isRestoreNoticeId(id?: string): boolean {
  return !!id && id.startsWith(RESTORE_NOTICE_PREFIX)
}

export function consumeShellPush(m: MainPush, s: Store, ctx: PushContext): boolean {
  const { set } = ctx
  switch (m.ch) {
    case 'session-moved': {
      const p = m.payload
      if (!p.ok) {
        set({ notices: ctx.pushNotice(s.notices, 'error', ctx.t('state.move.failed', { error: p.error ?? ctx.t('state.error.unknownReason') })) })
        break
      }
      const view = ctx.get()
      const showing = (state: Store) => state.peekedPath === p.sessionFile || state.session?.sessionFile === p.sessionFile || state.session?.sessionId === p.sessionId
      const wasShowing = showing(view)
      const note = p.continued
        ? ctx.t('state.move.continuedSuffix')
        : p.continuationError
          ? ctx.t('state.move.continuationErrorSuffix', { error: p.continuationError })
          : ''
      set({ notices: ctx.pushNotice(view.notices, 'info', ctx.t('state.move.moved', { cwd: p.cwd, note })) })
      void view.refreshSessions().then(() => {
        if (wasShowing && showing(ctx.get())) void ctx.get().switchSession(p.sessionFile)
      })
      break
    }
    case 'sessions-changed':
      void s.refreshSessions()
      break
    case 'win-state':
      set({ maximized: m.payload.maximized, alwaysOnTop: m.payload.alwaysOnTop })
      break
    case 'fast-mode':
      if (s.settings) set({ settings: { ...s.settings, sessionSpeeds: withSessionSpeed(s.settings.sessionSpeeds, m.payload.sessionId, m.payload.fastMode), defaultSessionSpeed: savedSpeed(m.payload.fastMode) } })
      break
    case 'close-ask':
      useCloseAsk.getState().show()
      break
    case 'ui-scale':
      set({
        zoom: m.payload,
        ...(s.settings ? { settings: { ...s.settings, uiScale: m.payload.uiScale } } : {})
      })
      break
    case 'browser-state': {
      const browserStates = m.payload.sessionId ? withBrowserState(s.browserStates, m.payload.sessionId, m.payload) : s.browserStates
      if (m.payload.sessionId && m.payload.sessionId !== (s.peekedSessionId ?? s.session?.sessionId ?? 'workspace')) {
        const known = s.browserStates[m.payload.sessionId]
        set({ browserStates })
        ctx.syncPaneBrowser(m.payload.sessionId, m.payload.open && m.payload.agentSessionId === m.payload.sessionId && !(known?.open && known.agentSessionId))
        break
      }
      if (!m.payload.open) releaseResource(browserResourceKey(m.payload.sessionId))
      const viewSessionId = s.peekedSessionId ?? s.session?.sessionId
      const agentArrived = m.payload.open && !!m.payload.agentSessionId && m.payload.agentSessionId === viewSessionId && (!s.browserState.open || s.browserState.agentSessionId !== m.payload.agentSessionId)
      set({ browserState: m.payload, browserStates })
      if (agentArrived) ctx.revealBrowser()
      ctx.applyBrowserVisibility()
      break
    }
    case 'terminal-jobs':
      useTerminalJobs.getState().set(m.payload)
      break
    case 'terminal':
      if (m.payload.kind === 'removed') {
        forgetTerminalActivity(m.payload.id)
        forgetTerminalRequest(m.payload.id)
      } else if (m.payload.kind === 'agent') {
        const phase = m.payload.agentPhase === 'start' ? 'start' : 'end'
        noteTerminalAgent(m.payload.id, phase, m.payload.agentAction ?? '')
        if (phase === 'start' && m.payload.owner) ctx.revealTerminal(m.payload.owner, m.payload.id)
      }
      break
    case 'log':
      set({ logs: [...s.logs, m.payload.text].slice(-200) })
      break
    case 'search-api-hint':
      set({
        notices: [
          ...s.notices.filter((n) => n.id !== 'search-api-hint'),
          { id: 'search-api-hint', type: 'info', text: 'search-api-hint', at: Date.now(), action: 'search-api-hint' }
        ]
      })
      break
    case 'pi-info':
      set({ piInfo: m.payload })
      break
    case 'auth-changed':
      set({ authRevision: s.authRevision + 1 })
      void ctx.get().loadAuthProviders()
      if (m.payload.providersChanged) pollModelsUntilChanged(() => ctx.get())
      break
    case 'editor-text':
      set({ editorInject: { text: m.payload, mode: 'replace' } })
      break
    case 'proc':
      if (m.payload.state === 'ready') {
        const becameReady = ctx.get().conn !== 'ready'
        set({ conn: 'ready', connDetail: '' })
        if (becameReady) {
          const current = ctx.get()
          void current.reloadModels()
          void current.reloadCommands()
          void current.refreshSessions()
        }
      }
      else if (m.payload.state === 'starting') set({ conn: 'starting' })
      else if (m.payload.state === 'exited') {
        set({
          conn: 'exited',
          connDetail: m.payload.detail || ctx.t('state.conn.kernelExited', { code: m.payload.code ?? 'null' }),
          ...(s.session ? { session: { ...s.session, isAgentRunning: false } } : {})
        })
      } else if (m.payload.state === 'error') {
        const detail = m.payload.detail ?? ctx.t('state.error.unknownError')
        set({
          conn: 'error',
          connDetail: detail,
          logs: [...s.logs, ctx.t('state.log.piError', { detail })].slice(-200),
          ...(s.session ? { session: { ...s.session, isAgentRunning: false } } : {})
        })
        ctx.alertAttention(s.settings, 'error', detail)
      } else if (m.payload.state === 'stderr' && m.payload.detail) {
        set({ logs: [...s.logs, m.payload.detail].slice(-200) })
      }
      break
    default:
      return false
  }
  return true
}

const SESSION_LOG_LIMIT = 32

export function keepSessionLog<T>(logs: Record<string, T[]>, sessionId: string, entries: T[]): Record<string, T[]> {
  const { [sessionId]: _, ...rest } = logs
  const kept = Object.entries(rest).slice(-(SESSION_LOG_LIMIT - 1))
  return { ...Object.fromEntries(kept), [sessionId]: entries }
}

export function consumeQuestionPush(m: MainPush, s: Store, ctx: PushContext): boolean {
  const { set } = ctx
  switch (m.ch) {
    case 'question-log':
      set({ questionLogs: keepSessionLog(s.questionLogs, m.payload.sessionId, m.payload.entries) })
      break
    case 'approval-log':
      set({ approvalLogs: keepSessionLog(s.approvalLogs, m.payload.sessionId, m.payload.entries) })
      break
    case 'ui-request': {
      const duplicate = s.uiRequests.some((request) => request.id === m.payload.id)
      set({
        uiRequests: duplicate
          ? s.uiRequests.map((request) => request.id === m.payload.id ? m.payload : request)
          : [...s.uiRequests, m.payload],
        ...(!duplicate ? { uiCollapsed: false } : {})
      })
      if (!duplicate && !m.replay) ctx.alertAttention(s.settings, 'question', m.payload.message ?? m.payload.title, undefined, undefined, undefined, m.payload.id)
      break
    }
    case 'ui-resolved': {
      const expired = m.payload.by === 'timeout' ? s.uiRequests.find((r) => r.id === m.payload.id) : undefined
      if (expired) useLateQuestions.getState().note(expired, s.session?.sessionId)
      // 到点或在别处答了：卡片没了，填了一半的内容也一起清掉
      dropAskDraft(m.payload.id)
      set({ uiRequests: s.uiRequests.filter((r) => r.id !== m.payload.id) })
      break
    }
    case 'ui-deadline':
      set({
        uiRequests: s.uiRequests.map((r) =>
          r.id === m.payload.id ? { ...r, timeout: m.payload.timeout, deadline: m.payload.deadline } : r
        )
      })
      break
    case 'notify': {
      const text = m.payload.message ?? ''
      if (m.payload.id === 'pinned-network-guard') {
        set({
          notices: ctx.pushNotice(
            s.notices,
            'error',
            ctx.t('net.guardDisabled', { reason: text || ctx.t('state.error.unknownReason') }),
            m.payload.id
          )
        })
        break
      }
      const query = s.nativeMcpStatus
      if (query?.pending && m.runtime?.sessionId === query.sessionId && (query.action ? isNativeMcpActionResult(text) : isNativeMcpStatus(text))) {
        set({ nativeMcpStatus: { ...query, pending: query.action === 'login' && isNativeMcpSignInPrompt(text), text } })
        break
      }

      if (s.startupPhase && !isRestoreNoticeId(m.payload.id) && (m.payload.notifyType ?? 'info') !== 'error') {
        set({ logs: [...s.logs, ctx.t('state.log.extension', { text })].slice(-200) })
        break
      }

      set({
        notices: ctx.pushNotice(
          s.notices,
          m.payload.notifyType ?? 'info',
          text,
          m.payload.id,
          m.runtime?.sessionId || true
        )
      })
      if ((m.payload.notifyType ?? 'info') === 'error') ctx.alertAttention(s.settings, 'error', text)
      break
    }
    case 'status': {
      const next = { ...s.statuses }
      if (m.payload.text === undefined) delete next[m.payload.key]
      else next[m.payload.key] = m.payload.text
      set({ statuses: next })
      break
    }
    case 'widget': {
      const next = { ...s.widgets }
      if (!m.payload.lines?.length) delete next[m.payload.key]
      else next[m.payload.key] = m.payload.lines
      set({ widgets: next })
      break
    }
    default:
      return false
  }
  return true
}

export function consumeSubagentPush(m: MainPush, s: Store, ctx: PushContext): boolean {
  const { set } = ctx
  switch (m.ch) {
    case 'subagent': {
      const idx = s.subagents.findIndex((r) => r.id === m.payload.id)
      const run = mergeSubagentRunPush(idx >= 0 ? s.subagents[idx] : undefined, m.payload)
      if (!run) {
        ctx.resyncSubagents()
        break
      }
      set({
        subagents:
          idx >= 0
            ? s.subagents.map((r) => (r.id === run.id ? run : r))
            : [...s.subagents, run]
      })
      break
    }
    case 'subagent-cleared-usage':
      set({ clearedSubagentUsage: m.payload })
      break
    case 'subagent-remove': {
      const removed = s.subagents.find((r) => r.id === m.payload)
      if (!removed) break
      set({
        subagents: s.subagents.filter((r) => r.id !== m.payload),
        clearedSubagentUsage: mergeClearedUsage([...s.clearedSubagentUsage, clearedUsageOf(removed)])
      })
      break
    }
    case 'workflow':
      useWorkflows.getState().upsert(m.payload)
      break
    default:
      return false
  }
  return true
}

export function consumeTaskStatePush(m: MainPush, _s: Store, ctx: PushContext): boolean {
  const { set } = ctx
  switch (m.ch) {
    case 'todos':
      set({ todos: m.payload })
      break
    case 'todo-history':
      set({ todoHistory: m.payload })
      break
    case 'approval':
      if (!_s.approvals.some((item) => item.id === m.payload.id)) set({ approvals: [..._s.approvals, m.payload] })
      else set({ approvals: _s.approvals.map((item) => (item.id === m.payload.id ? m.payload : item)) })
      break
    case 'git-install':
      set({ gitInstall: m.payload })
      if (m.payload.phase === 'done') set({ notices: _s.notices.filter((n) => n.id !== 'git-install') })
      break
    case 'worktree-setup':
      advanceWorktreeLaunch(m.payload)
      break
    case 'approval-close':
      set({ approvals: _s.approvals.filter((item) => item.id !== m.payload.id) })
      break
    case 'approval-review':
      set({ approvalReviews: [..._s.approvalReviews.filter((item) => item.id !== m.payload.id), m.payload] })
      break
    case 'approval-review-done':
      set({ approvalReviews: _s.approvalReviews.filter((item) => item.id !== m.payload.id) })
      break
    case 'title':
      document.title = m.payload.trim() || ctx.t('state.appName')
      break
    default:
      return false
  }
  return true
}
