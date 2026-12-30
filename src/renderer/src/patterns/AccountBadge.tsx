import { useMemo, type ReactElement } from 'react'
import { badgeStyle } from '../../../shared/codex-badge'
import { codexNumber } from '../../../shared/codex-provider'
import { useStore } from '../state/store'
import { cx } from '../ui/cx'
import './AccountBadge.css'

export function useMultipleCodexAccounts(): boolean {
  const models = useStore(s => s.models)
  return useMemo(() => new Set(models.map(m => m.provider).filter(codexNumber)).size > 1, [models])
}

export function AccountBadge({ instance, className, borderColor }: {
  instance: string
  className?: string
  borderColor?: string
}): ReactElement | null {
  const badge = useStore(s => s.settings?.codexBadges?.[instance])
  const number = codexNumber(instance)
  if (!number) return null
  return (
    <span className={cx('account-mark', className)} data-custom={badge?.text ? '1' : undefined}
      style={{ ...badgeStyle(badge?.color), borderColor }}>
      {badge?.text || number}
    </span>
  )
}
