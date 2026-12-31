import type { ModelInfo, SessionContextUsage, SessionSelection, SessionState } from '../../../shared/ipc'
import type { Store } from './store'
import { sameSessionFile, viewIdentityOf } from './view-identity'

type ContextSession = Pick<SessionState, 'model' | 'autoCompactionEnabled' | 'contextFrom' | 'isStreaming' | 'isAgentRunning'> & Partial<SessionState>

export interface ContextView {
  session: ContextSession | null
  contextUsage: SessionContextUsage | undefined
}

type ContextViewState = Pick<Store, 'session' | 'stats' | 'pendingActivation' | 'peekedSessionId' | 'peekedPath' | 'models'>

// 切换会话的途中 pendingActivation 还是上一个会话的，必须确认它属于当前视图。
function previewSelection(s: ContextViewState): SessionSelection | undefined {
  const pending = s.pendingActivation
  if (!pending?.selection) return undefined
  const view = viewIdentityOf(s)
  const own = view.sessionFile && pending.sessionFile
    ? sameSessionFile(view.sessionFile, pending.sessionFile)
    : !!view.sessionId && view.sessionId === pending.sessionId
  return own ? pending.selection : undefined
}

function modelOf(key: string, models: readonly ModelInfo[]): ModelInfo | undefined {
  const known = models.find((model) => `${model.provider}/${model.id}` === key)
  if (known) return known
  const split = key.indexOf('/')
  if (split <= 0) return undefined
  const id = key.slice(split + 1)
  return { provider: key.slice(0, split), id, name: id, reasoning: false, contextWindow: 0 }
}

function buildPreview(selection: SessionSelection, session: SessionState | null, models: readonly ModelInfo[]): ContextView {
  const model = session?.model ?? (selection.model ? modelOf(selection.model, models) : undefined)
  const { context } = selection
  const contextWindow = context?.contextWindow ?? model?.contextWindow ?? 0
  return {
    session: session ?? { model, autoCompactionEnabled: selection.autoCompactionEnabled, contextFrom: context?.contextFrom, isStreaming: false, isAgentRunning: false },
    contextUsage: context && {
      tokens: context.tokens,
      contextWindow,
      percent: contextWindow > 0 ? (context.tokens / contextWindow) * 100 : null,
      ...(selection.model ? { modelKey: selection.model } : {}),
      ...(context.estimated ? { estimated: true } : {})
    }
  }
}

const CONTEXT_VIEWS_KEPT = 6

function createContextViewSelector(): (s: ContextViewState) => ContextView {
  // 分屏里几个会话轮流来取，只记一份会互相顶掉、每次都换新对象
  let kept: { deps: readonly unknown[]; view: ContextView }[] = []
  return (s) => {
    const live = s.stats?.contextUsage
    const selection = live ? undefined : previewSelection(s)
    const deps = [s.session, live, selection, selection ? s.models : undefined]
    const found = kept.find((item) => item.deps.every((value, i) => value === deps[i]))
    if (found) return found.view
    const view: ContextView = selection ? buildPreview(selection, s.session, s.models) : { session: s.session, contextUsage: live }
    kept = [{ deps, view }, ...kept].slice(0, CONTEXT_VIEWS_KEPT)
    return view
  }
}

// 当前视图的上下文占用：有运行进程用它的统计，只读预览的历史会话用会话文件里最后一次记录。
export const contextViewOf = createContextViewSelector()
