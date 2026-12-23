import type { JSX } from 'react'
import { mentionsComputerUse } from '../../../../shared/computer-mention'
import { normalizePermissionMode } from '../../../../shared/approval'
import { useT } from '../../i18n'
import { useStore } from '../../state/store'
import { ComposerBanner } from '../../t3/components/chat/ComposerBanner'
import { Badge } from '../../ui'
import { ComputerUse } from '../../ui/icons'

export function ComputerGrantBar({ value }: { value: string }): JSX.Element | null {
  const t = useT()
  const unrestricted = useStore((s) => normalizePermissionMode(s.settings?.permissionMode) !== 'danger')
  if (!mentionsComputerUse(value)) return null
  return (
    <ComposerBanner.Root variant="warning" density="comfortable" role="status" data-testid="composer-computer-grant">
      <ComposerBanner.Row>
        <ComposerBanner.Icon>
          <ComputerUse />
        </ComposerBanner.Icon>
        <ComposerBanner.Content>{t(unrestricted ? 'composer.computerGrant.all' : 'composer.computerGrant.ask')}</ComposerBanner.Content>
        <ComposerBanner.Actions>
          <Badge tone="ask">{t('composer.computerGrant.once')}</Badge>
        </ComposerBanner.Actions>
      </ComposerBanner.Row>
    </ComposerBanner.Root>
  )
}
