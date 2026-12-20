import type { ReactElement } from 'react'
import { PrivateText } from '../../ui-coss/private-mask'
import { useT } from '../../i18n'

export function QuotaEmail({ email, alias }: { email: string; alias?: string }): ReactElement {
  const t = useT()
  return (
    <PrivateText
      className="wb-quota-email"
      value={email}
      cover={alias ? <span className="wb-quota-mask">{alias}</span> : undefined}
      showLabel={t('quota.showEmail')}
      hideLabel={t('quota.hideEmail')}
    />
  )
}
