import { create } from 'zustand'
import { openPanelTool } from './panel-actions'
import { focusInteractedTile } from '../../state/split-interaction'
import { currentWorkspaceOwner } from './use-owner'

interface TraceAnchor {
  ownerKey: string
  messageId: string
}

export const useTraceAnchor = create<{ anchor: TraceAnchor | null }>(() => ({ anchor: null }))

export function openTurnTrace(messageId: string): void {
  focusInteractedTile()
  const owner = currentWorkspaceOwner()
  if (!owner.sessionId && !owner.sessionFile) return
  useTraceAnchor.setState({ anchor: { ownerKey: owner.key, messageId } })
  openPanelTool('trace')
}
