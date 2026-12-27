import { useStore } from '../state/store'
import { contextViewOf } from '../state/context-view'
import { autoCompactLimitOf, contextUsageSummary } from '../features/workbench/context-pane-view'

export function useContextUsage() {
  const { session, contextUsage: usage } = useStore(contextViewOf)
  const autoCompactTokens = useStore((s) => s.settings?.autoCompactTokens)
  const autoCompactLimit = autoCompactLimitOf(session, { autoCompactTokens })
  const summary = contextUsageSummary(session, usage ? { contextUsage: usage } : null, autoCompactLimit)
  return {
    autoCompactLimit,
    summary,
    session,
    usage,
    matches: summary.matchesModel,
    windowSize: summary.windowSize,
    known: summary.known,
    tokens: summary.tokens,
    percent: summary.percent,
    tone: summary.tone,
    windowAssumed: summary.windowAssumed
  }
}
