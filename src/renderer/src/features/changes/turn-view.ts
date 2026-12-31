import { create } from 'zustand'
import { panelGroups, toolSurface, useRightPanel, type RightPanelState } from '../../state/right-panel'
import { openPanelSurface } from '../workbench/panel-actions'
import { currentWorkspaceOwner } from '../workbench/use-owner'
import type { TurnChangeRow, TurnFileEdit } from '../session/turn-changes'
import type { ReplyFileLink } from '../session/turn-outcome'

export interface TurnViewFile extends TurnChangeRow {
  edits: readonly TurnFileEdit[]
  ignored: boolean
}

/** 右栏「改动」里某一轮的改动：内容来自这一轮的工具记录，不看 Git，所以被忽略的文件、非 Git 目录、早先的几轮都能看 */
export interface TurnView {
  key: string
  cwd?: string
  files: readonly TurnViewFile[]
  deliverables: readonly ReplyFileLink[]
  added: number
  removed: number
  prompt: { text: string; timestamp?: number } | null
}

interface TurnViewState {
  byOwner: Readonly<Record<string, { panelKey: string; view: TurnView }>>
}

const CHANGES = toolSurface('changes')

export const useTurnViews = create<TurnViewState>(() => ({ byOwner: {} }))

export function showTurnChanges(view: TurnView): void {
  openPanelSurface(CHANGES)
  const owner = currentWorkspaceOwner().key
  const panelKey = useRightPanel.getState().key
  useTurnViews.setState((state) => ({ byOwner: { ...state.byOwner, [owner]: { panelKey, view } } }))
}

export function leaveTurnChanges(owner = currentWorkspaceOwner().key): void {
  useTurnViews.setState((state) => {
    if (!state.byOwner[owner]) return state
    const { [owner]: _gone, ...byOwner } = state.byOwner
    return { byOwner }
  })
}

function changesTabShown(panel: Pick<RightPanelState, 'byKey'>, panelKey: string): boolean {
  const entry = panel.byKey[panelKey]
  return !!entry?.open && panelGroups(entry).some((group) => group.active === CHANGES.id)
}

export function useTurnChangesShown(key: string): boolean {
  const panelKey = useTurnViews((state) => Object.values(state.byOwner).find((item) => item.view.key === key)?.panelKey ?? null)
  return useRightPanel((state) => panelKey !== null && changesTabShown(state, panelKey))
}

// 标签关掉就忘掉这一轮：下次从别处打开「改动」看到的还是整个工作区
useRightPanel.subscribe((state, previous) => {
  if (state.byKey === previous.byKey) return
  for (const [owner, { panelKey }] of Object.entries(useTurnViews.getState().byOwner)) {
    if (!state.byKey[panelKey]?.surfaces.some((surface) => surface.id === CHANGES.id)) leaveTurnChanges(owner)
  }
})
