import { useEffect } from 'react'
import { useStore } from '../../state/store'
import { panelKeyFor, useRightPanel } from '../../state/right-panel'
import { useSplitView } from '../../state/split-view'
import { removedRunIds, subagentPaneId, subagentRunOfPane } from './subagent-panes'

// 分屏时每一格的右栏都看得见，正在看的子代理可能不止一个
function watchedSubagents(): string[] {
  const { key, byKey } = useRightPanel.getState()
  const tiles = useSplitView.getState().split?.tiles ?? []
  const keys = new Set([key, ...tiles.flatMap((tile) => (tile.sessionId ? [panelKeyFor(tile.sessionId)] : []))])
  const runs = new Set<string>()
  for (const item of keys) {
    const entry = byKey[item]
    const run = entry?.open ? subagentRunOfPane(entry.active) : null
    if (run) runs.add(run)
  }
  return [...runs]
}

export function usePruneSubagentSurfaces(): void {
  useEffect(() => {
    let alive = true
    void window.yan.subagents
      .list()
      .then((runs) => {
        if (!alive) return
        const known = new Set(runs.map((run) => run.id))
        const stale = new Set<string>()
        for (const entry of Object.values(useRightPanel.getState().byKey)) {
          for (const surface of entry.surfaces) if (surface.kind === 'subagent' && !known.has(surface.runId)) stale.add(surface.id)
        }
        if (stale.size) useRightPanel.getState().drop([...stale])
      })
      .catch(() => undefined)
    const unsubscribe = useStore.subscribe((state, previous) => {
      if (state.subagents === previous.subagents) return
      const removed = removedRunIds(previous.subagents, state.subagents)
      if (removed.length) useRightPanel.getState().drop(removed.map(subagentPaneId))
    })
    let watched: string | undefined
    const syncWatched = (): void => {
      const next = watchedSubagents()
      if (next.join('|') === watched) return
      watched = next.join('|')
      void window.yan.subagents.watch?.(next)?.catch(() => undefined)
    }
    syncWatched()
    const unwatch = useRightPanel.subscribe(syncWatched)
    const unsplit = useSplitView.subscribe(syncWatched)
    return () => {
      alive = false
      unsubscribe()
      unwatch()
      unsplit()
    }
  }, [])
}
