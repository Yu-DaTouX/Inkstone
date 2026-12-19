import type { ReactElement } from 'react'
import { useT } from '../../i18n'
import { useStore } from '../../state/store'
import { SettingsLine, SettingsSegmented } from '../settings/coss/kit'

export function CloseActionSetting(): ReactElement {
  const t = useT()
  const action = useStore((s) => s.settings?.closeAction)
  const patchSettings = useStore((s) => s.patchSettings)
  return (
    <SettingsLine
      settingId="close-action"
      label={t('window.close.title')}
      description={t(action === 'quit' ? 'window.close.quitSet' : action === 'tray' ? 'window.close.traySet' : 'window.close.unset')}
      fill
      control={
        <SettingsSegmented<'quit' | 'tray' | ''>
          label={t('window.close.title')}
          value={action ?? ''}
          options={[
            { value: 'quit', label: t('window.close.quit'), testId: 'v3-close-action-quit' },
            { value: 'tray', label: t('window.close.tray'), testId: 'v3-close-action-tray' }
          ]}
          onChange={(value) => {
            if (value) void patchSettings({ closeAction: value }).catch(() => undefined)
          }}
        />
      }
    />
  )
}
