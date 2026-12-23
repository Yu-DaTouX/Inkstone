import { useState, type JSX } from 'react'
import { claimFreshArrival } from '../../ui/motion-hooks'
import type { ApprovalChoice, ApprovalReceipt as ApprovalReceiptRecord } from '../../../../shared/approval'
import { Card, CardBody, CardCode, CardChevron, CardHead, CardMeta, CardStatus, CardSummary, CardTime, CardTitle, type CardStatusTone } from '../../ui/Card'
import { Icon } from './Icon'
import { useI18n } from '../../i18n'
import { localizeApprovalText } from './approval-reason-text'
import { useSessionText, type SessionTextKey } from './text'
import type { UIToolCall } from '../../../../shared/ui-message'
import { revealHiddenChars } from './approval-keys'
import { commandOf } from './tool-run-model'
import './approval.css'

type ReceiptView = ApprovalReceiptRecord & { detail?: string }

export function receiptForCall(call: UIToolCall, approval: ApprovalReceiptRecord): ReceiptView {
  return { ...approval, detail: commandOf(call) }
}

export function ApprovalDetail({ detail }: { detail: string }): JSX.Element {
  return <CardCode className="v3-approval-history-detail">{revealHiddenChars(detail)}</CardCode>
}

const RECEIPT_STATUS: Record<ApprovalChoice, { tone: CardStatusTone; key: SessionTextKey; icon: 'check' | 'deny' | 'shield' }> = {
  once: { tone: 'ok', key: 'approvalAllowedOnce', icon: 'check' },
  session: { tone: 'ok', key: 'approvalAllowedSession', icon: 'check' },
  remember: { tone: 'ok', key: 'approvalAllowedRemember', icon: 'check' },
  deny: { tone: 'muted', key: 'approvalDenied', icon: 'deny' }
}

type SessionTextFn = ReturnType<typeof useSessionText>

function receiptTitle(approval: Pick<ApprovalReceiptRecord, 'kind' | 'title' | 'reasons'>, lang: string, tt: SessionTextFn): string {
  const title = localizeApprovalText(approval.title, lang)
  const n = approval.kind === 'danger' ? approval.reasons?.length ?? 0 : 0
  return n > 1 ? tt('approvalMoreReasons', { title, n, more: n - 1 }) : title
}

function reasonList(approval: Pick<ApprovalReceiptRecord, 'title' | 'reasons'>, lang: string): string[] {
  const reasons = (approval.reasons ?? []).filter(Boolean)
  if (reasons.length === 1 && reasons[0] === approval.title) return []
  return reasons.map((reason) => localizeApprovalText(reason, lang))
}

function statusOf(approval: ApprovalReceiptRecord): (typeof RECEIPT_STATUS)[ApprovalChoice] {
  const base = RECEIPT_STATUS[approval.choice]
  if (approval.reviewer !== 'model') return base
  return { ...base, key: approval.choice === 'deny' ? 'approvalReviewDenied' : 'approvalReviewAllowed' }
}

export function TurnApprovalLine({ approvals }: { approvals: readonly ReceiptView[] }): JSX.Element | null {
  const tt = useSessionText()
  const { lang } = useI18n()
  const [open, setOpen] = useState(false)
  const last = approvals.at(-1)
  if (!last) return null
  const denied = approvals.filter((approval) => approval.choice === 'deny').length
  const single = approvals.length === 1
  const mixed = !single && denied > 0 && denied < approvals.length
  const status = mixed ? { ...RECEIPT_STATUS.once, tone: 'muted' as const, icon: 'shield' as const } : single ? statusOf(last) : RECEIPT_STATUS[denied === approvals.length ? 'deny' : 'once']
  const label = single ? tt(status.key) : tt('approvalSummary', { n: approvals.length, ok: approvals.length - denied, no: denied })
  const expandable = !single || !!last.detail || !!last.feedback || reasonList(last, lang).length > 0
  const shown = open && expandable
  const row = (
    <>
      <CardStatus tone={status.tone} icon={<Icon name={status.icon} size={13} />}>{label}</CardStatus>
      {single && last.title ? <span className="v3-approval-line-title">{receiptTitle(last, lang, tt)}</span> : null}
      {single && last.feedback && !shown ? <span className="v3-approval-line-reason">{tt('approvalDeniedReason', { reason: last.feedback })}</span> : null}
      {expandable ? <span className="v3-approval-line-chev"><CardChevron /></span> : null}
      <CardTime at={last.at} className="v3-approval-line-time" />
    </>
  )
  return (
    <div className="v3-approval-line-wrap" data-choice={single ? last.choice : undefined} data-reviewer={single ? last.reviewer : undefined} data-testid="v3-turn-approval-line">
      {expandable ? (
        <button type="button" className="v3-approval-line" aria-expanded={shown} title={tt('approvalViewDetails')} onClick={() => setOpen(!open)}>{row}</button>
      ) : (
        <div className="v3-approval-line">{row}</div>
      )}
      {shown ? (
        <div className="v3-approval-line-body" data-testid="v3-turn-approval-body">
          {approvals.map((approval) => (
            <div key={approval.id} className="v3-approval-line-item">
              {single ? null : <span className="v3-approval-line-item-status">{tt(statusOf(approval).key)} · {receiptTitle(approval, lang, tt)}</span>}
              <ApprovalReasons approval={approval} lang={lang} />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function ApprovalReasons({ approval, lang }: { approval: ReceiptView; lang: string }): JSX.Element {
  const tt = useSessionText()
  const reasons = reasonList(approval, lang)
  return (
    <>
      {reasons.length ? (
        <ul className="v3-approval-receipt-reasons">
          {reasons.map((reason, index) => <li key={index}>{reason}</li>)}
        </ul>
      ) : null}
      {approval.detail ? <ApprovalDetail detail={approval.detail} /> : null}
      {approval.feedback ? <div className="v3-approval-receipt-feedback">{tt('approvalDeniedReason', { reason: approval.feedback })}</div> : null}
    </>
  )
}

export function ApprovalReceipt({ approval }: { approval: ReceiptView }): JSX.Element {
  const tt = useSessionText()
  const { lang } = useI18n()
  const status = statusOf(approval)
  const [fresh] = useState(() => claimFreshArrival('approval', approval.at))
  const [open, setOpen] = useState(false)
  const expandable = !!approval.detail || !!approval.feedback || reasonList(approval, lang).length > 0
  const head = (
    <>
      <CardStatus tone={status.tone} icon={<Icon name={status.icon} size={13} />}>{tt(status.key)}</CardStatus>
      {approval.title ? <CardTitle className="v3-approval-receipt-title">{receiptTitle(approval, lang, tt)}</CardTitle> : null}
      <CardMeta><CardTime at={approval.at} /></CardMeta>
    </>
  )
  return (
    <Card receipt padding="none" className="v3-approval-receipt" data-fresh={fresh ? '' : undefined} data-choice={approval.choice} data-reviewer={approval.reviewer} data-testid="v3-approval-receipt">
      {expandable ? (
        <CardSummary className="v3-approval-receipt-head" expanded={open} onPress={() => setOpen(!open)} title={tt('approvalViewDetails')}>{head}</CardSummary>
      ) : (
        <CardHead className="v3-approval-receipt-head">{head}</CardHead>
      )}
      {open ? (
        <CardBody className="v3-approval-receipt-body" data-testid="v3-approval-receipt-body"><ApprovalReasons approval={approval} lang={lang} /></CardBody>
      ) : approval.feedback ? <div className="v3-approval-receipt-reason">{tt('approvalDeniedReason', { reason: approval.feedback })}</div> : null}
    </Card>
  )
}
