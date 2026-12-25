import type { JSX } from 'react'
import { useI18n } from '../../i18n'
import { approvalCardText, type ApprovalRequest } from '../../../../shared/approval'
import { Spinner } from '../../ui'
import { Card, CardBody, CardCode, CardHead, CardStatus, CardTitle } from '../../ui/Card'
import { localizeApprovalText } from './approval-reason-text'
import { revealHiddenChars } from './approval-keys'
import { useSessionText } from './text'
import './approval.css'

export function ApprovalReviewCard({ request }: { request: ApprovalRequest }): JSX.Element {
  const tt = useSessionText()
  const { lang } = useI18n()
  const cardText = approvalCardText(request)
  const headline = localizeApprovalText(cardText.headline, lang)
  return (
    <Card
      padding="md"
      className="v3-approval v3-approval-reviewing"
      role="status"
      aria-live="polite"
      aria-label={`${tt('approvalReviewing')} ${headline}`}
      data-testid="v3-approval-review"
      data-kind={request.kind}
    >
      <CardHead className="v3-approval-head">
        <CardStatus tone="run" icon={<Spinner size="xs" />} title={tt('approvalReviewingHint')} data-testid="v3-approval-review-status">{tt('approvalReviewing')}</CardStatus>
        <CardTitle className="v3-approval-title">{headline}</CardTitle>
      </CardHead>
      <CardBody className="v3-approval-body">
        {cardText.reasons.length ? (
          <ul className="v3-approval-reasons" data-testid="v3-approval-reasons">
            {cardText.reasons.map((reason, i) => <li key={i}>{localizeApprovalText(reason, lang)}</li>)}
          </ul>
        ) : null}
        {request.detail ? <CardCode className="v3-approval-detail" data-testid="v3-approval-detail">{revealHiddenChars(request.detail)}</CardCode> : null}
      </CardBody>
    </Card>
  )
}
