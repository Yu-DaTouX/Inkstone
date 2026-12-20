import type { Store } from '../../state/store'
import { approvalHeadline } from '../../../../shared/approval'
import { approvalRisk, type ApprovalRisk } from '../session/approval-risk'

export type PeerAsk = { kind: 'answer' | 'approval'; text: string; risk?: ApprovalRisk }

export function createPeerAskSelector(sessionId: string | undefined) {
  let approvals: Store['approvals'] | undefined
  let approval: { text: string; risk: ApprovalRisk } | undefined
  let previous: PeerAsk | null = null
  return (state: Pick<Store, 'approvals' | 'sessionRuntimes'>): PeerAsk | null => {
    if (!sessionId) return null
    if (state.approvals !== approvals) {
      approvals = state.approvals
      const request = approvals.find((item) => item.sessionId === sessionId)
      approval = request ? { text: approvalHeadline(request), risk: approvalRisk(request) } : undefined
    }
    const request = approval === undefined ? state.sessionRuntimes[sessionId]?.uiRequests[0] : undefined
    if (approval === undefined && !request) return previous = null
    const kind = approval !== undefined ? 'approval' : 'answer'
    const text = approval?.text ?? (request?.message || request?.title || '')
    const risk = approval?.risk
    if (previous?.kind !== kind || previous.text !== text || previous.risk !== risk) previous = { kind, text, ...(risk ? { risk } : {}) }
    return previous
  }
}
