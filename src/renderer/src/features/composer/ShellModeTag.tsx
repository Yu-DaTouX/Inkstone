import type { JSX } from 'react'
import { useT } from '../../i18n'
import { Badge, IconButton } from '../../ui'
import { Terminal, X } from '../../ui/icons'

export function ShellModeTag({ onExit }: { onExit: () => void }): JSX.Element {
  const t = useT()
  return (
    <Badge tone="run" className="composer-v3__mode composer-v3__shell" data-mode="bash" data-testid="composer-mode" title={t('composer.bashModeTip')}>
      <Terminal aria-hidden="true" className="composer-v3__shell-icon" />
      {t('composer.bashMode')}
      <IconButton
        size="micro"
        variant="plain"
        className="composer-v3__shell-exit"
        aria-label={t('composer.bashExit')}
        excludeFromTabOrder
        preventFocusOnPress
        onPress={onExit}
        data-testid="composer-shell-exit"
      >
        <X size={12} aria-hidden="true" />
      </IconButton>
    </Badge>
  )
}
