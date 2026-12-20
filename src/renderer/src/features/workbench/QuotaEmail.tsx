import { useState, type ReactElement } from 'react'
import { useT } from '../../i18n'

export function QuotaEmail({ email, alias }: { email: string; alias?: string }): ReactElement {
  const t = useT()
  const [shown, setShown] = useState(false)
  return (
    <button
      type="button"
      className="wb-quota-email"
      data-shown={shown || undefined}
      aria-label={shown ? `${t('quota.hideEmail')}: ${email}` : t('quota.showEmail')}
      title={shown ? email : t('quota.showEmail')}
      onClick={() => setShown((value) => !value)}
    >
      <span className="wb-quota-mask" aria-hidden="true">{alias}</span>
      {shown ? <span className="wb-quota-address">{email}</span> : null}
    </button>
  )
}
