import { createContext, useContext } from 'react'
import { create } from 'zustand'
import type { UIMessage } from '../../../shared/ipc'
import type { Store } from './store'
import { displayedSessionOf, sameSplitSession, type SplitSessionRef } from './split-view'
import { newestMessages } from './split-snapshots'
import { sameSessionFile } from './view-identity'

export interface SessionScope {
  target: SplitSessionRef
  project: (state: Store) => Store
}

type ViewFields = Pick<
  Store,
  | 'session'
  | 'stats'
  | 'queue'
  | 'messages'
  | 'todos'
  | 'todoHistory'
  | 'uiRequests'
  | 'statuses'
  | 'widgets'
  | 'widgetPlacements'
  | 'runTail'
  | 'peekedPath'
  | 'peekedSessionId'
  | 'peekNote'
  | 'switchLoading'
  | 'pendingActivation'
  | 'activeRunnerId'
  | 'browserState'
>

const NO_MESSAGES: UIMessage[] = []
const NO_BROWSER: Store['browserState'] = { open: false, url: '', title: '', loading: false, canGoBack: false, canGoForward: false }
const NO_QUEUE: Store['queue'] = { steering: [], followUp: [] }
const NO_TODOS: Store['todos'] = []
const NO_HISTORY: Store['todoHistory'] = []
const NO_REQUESTS: Store['uiRequests'] = []
const NO_STATUSES: Store['statuses'] = {}
const NO_WIDGETS: Store['widgets'] = {}
const NO_PLACEMENTS: Store['widgetPlacements'] = {}

const sameRecord = (a: Record<string, unknown>, b: Record<string, unknown>): boolean => Object.keys(b).every((key) => Object.is(a[key], b[key]))

function runnerOf(state: Pick<Store, 'runners'>, id: string | undefined, path: string | undefined): Store['runners'][number] | undefined {
  return state.runners.find((runner) => (!!id && runner.sessionId === id) || (!!path && sameSessionFile(runner.sessionFile, path)))
}

/**
 * 把全局状态换成「正看着 target 这个会话」的样子。面板和会话栏读的都是全局的当前会话，
 * 分屏里每一格套上自己的投影，就能各画各的；焦点换到别处，这一格读到的内容不变。
 */
export function createSessionScope(target: SplitSessionRef, readHistory: () => UIMessage[] | undefined = () => undefined): SessionScope {
  // 焦点还在这一格时最后看到的样子：没有运行实例的会话，离开焦点后只能靠它
  let last: ViewFields | null = null
  let state: Store | null = null
  let history: UIMessage[] | undefined
  let result: Store | null = null
  let dormant: NonNullable<Store['pendingActivation']> | null = null

  const dormantActivation = (sessionId: string | undefined, sessionFile: string | undefined, cwd: string): NonNullable<Store['pendingActivation']> => {
    if (!dormant || dormant.sessionId !== sessionId || dormant.sessionFile !== sessionFile || dormant.cwd !== cwd) dormant = { sessionId, sessionFile, cwd }
    return dormant
  }

  const view = (s: Store, past: UIMessage[] | undefined): ViewFields => {
    const shown = displayedSessionOf(s)
    const displayed = sameSplitSession(shown, target)
    const id = target.sessionId ?? (displayed ? shown?.sessionId : undefined)
    const cached = id ? s.sessionRuntimes[id] : undefined
    const path = target.path ?? (displayed ? shown?.path : undefined) ?? cached?.session?.sessionFile
    const runner = runnerOf(s, id, path)
    const settled = displayed && !s.peekedPath && !s.peekedSessionId
    const pending = s.pendingActivation
    const ownPending = pending && sameSplitSession({ sessionId: pending.sessionId, path: pending.sessionFile }, { sessionId: id, path }) ? pending : null
    const session = displayed ? s.session ?? cached?.session ?? null : cached?.session ?? last?.session ?? null
    // 切换焦点的途中 peekedPath、pendingActivation 会短暂换成别的值，有运行实例的会话按已激活算，终端和浏览器才不会闪一下
    const live = settled || (!!session && !!runner && !ownPending)
    const base = {
      runTail: displayed ? s.runTail : null,
      peekNote: displayed ? s.peekNote : live ? null : last?.peekNote ?? null,
      activeRunnerId: runner?.runId ?? s.activeRunnerId,
      browserState: s.browserState.sessionId === id ? s.browserState : (id ? s.browserStates[id] : undefined) ?? NO_BROWSER
    }
    if (settled) {
      return {
        ...base,
        session: s.session,
        stats: s.stats,
        queue: s.queue,
        messages: s.messages,
        todos: s.todos,
        todoHistory: s.todoHistory,
        uiRequests: s.uiRequests,
        statuses: s.statuses,
        widgets: s.widgets,
        widgetPlacements: s.widgetPlacements,
        peekedPath: null,
        peekedSessionId: null,
        switchLoading: s.switchLoading,
        pendingActivation: pending
      }
    }
    const messages = newestMessages(displayed ? s.messages : undefined, cached?.messages, past, last?.messages) ?? NO_MESSAGES
    const from = displayed ? s : cached
    return {
      ...base,
      session: live ? session : displayed ? s.session : null,
      stats: from?.stats ?? cached?.stats ?? last?.stats ?? null,
      queue: from?.queue ?? NO_QUEUE,
      messages,
      todos: from?.todos.length ? from.todos : last?.todos ?? NO_TODOS,
      todoHistory: from?.todoHistory.length ? from.todoHistory : last?.todoHistory ?? NO_HISTORY,
      uiRequests: from?.uiRequests ?? NO_REQUESTS,
      statuses: from?.statuses ?? NO_STATUSES,
      widgets: from?.widgets ?? NO_WIDGETS,
      widgetPlacements: from?.widgetPlacements ?? NO_PLACEMENTS,
      peekedPath: live ? null : path ?? null,
      peekedSessionId: live ? null : id ?? null,
      switchLoading: displayed && s.switchLoading && !messages.length,
      pendingActivation: live
        ? null
        : ownPending ?? last?.pendingActivation ?? dormantActivation(id, path, summaryCwd(s, id, path) ?? cached?.session?.cwd ?? '')
    }
  }

  return {
    target,
    project: (s) => {
      const past = readHistory()
      if (result && s === state && past === history) return result
      const fields = view(s, past)
      state = s
      history = past
      if (sameSplitSession(displayedSessionOf(s), target)) last = fields
      result = sameRecord(s as unknown as Record<string, unknown>, fields) ? s : { ...s, ...fields }
      return result
    }
  }
}

function summaryCwd(state: Pick<Store, 'sessions'>, id: string | undefined, path: string | undefined): string | undefined {
  return state.sessions.find((item) => (id ? item.id === id : sameSessionFile(item.path, path)))?.cwd
}

/** 没有焦点的会话从会话文件读到的完整记录，由消息流那边读好后放进来，会话栏和面板不再各读一遍 */
export const usePaneHistory = create<{ byPane: Record<string, UIMessage[]> }>(() => ({ byPane: {} }))

export function sharePaneHistory(pane: string, messages: UIMessage[]): () => void {
  usePaneHistory.setState((state) => ({ byPane: { ...state.byPane, [pane]: messages } }))
  return () =>
    usePaneHistory.setState((state) => {
      if (state.byPane[pane] !== messages) return state
      const { [pane]: _gone, ...rest } = state.byPane
      return { byPane: rest }
    })
}

export const SessionScopeContext = createContext<SessionScope | null>(null)

export function useSessionScope(): SessionScope | null {
  return useContext(SessionScopeContext)
}

type SelectorHook<S> = { <T>(selector: (state: S) => T): T; (): S }

/** 给全局 store 的 hook 加上作用域；getState、setState、subscribe 不变，始终是真正的全局状态 */
export function withSessionScope<H extends SelectorHook<Store>>(base: H): H {
  const scoped = <T>(selector?: (state: Store) => T): T | Store => {
    const scope = useContext(SessionScopeContext)
    const pick = selector ?? ((state: Store): Store => state)
    return base((scope ? (state: Store) => pick(scope.project(state)) : pick) as (state: Store) => T | Store)
  }
  return Object.assign(scoped, base) as unknown as H
}
