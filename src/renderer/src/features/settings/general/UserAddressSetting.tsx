import { useState, type ReactElement } from 'react'
import { useI18n } from '../../../i18n'
import { useStore } from '../../../state/store'
import { SettingsLine, SettingsSubLine, SettingsSwitch, SettingsText } from '../coss/kit'
import { generalText } from './general-text'

export function UserAddressSetting(): ReactElement {
  const { lang } = useI18n()
  const text = generalText(lang)
  const profile = useStore((s) => s.settings?.profile)
  const enabled = useStore((s) => s.settings?.userAddressEnabled !== false)
  const patchSettings = useStore((s) => s.patchSettings)
  const [draft, setDraft] = useState<string | null>(null)

  const commit = (): void => {
    const current = useStore.getState().settings?.profile
    if (draft === null || !current) return
    const name = draft.trim()
    if (name === current.name) {
      setDraft(null)
      return
    }
    void patchSettings({ profile: { ...current, name } }).then(() => {
      setDraft((value) => value === draft ? null : value)
    }).catch(() => {})
  }

  return (
    <SettingsLine
      settingId="session-user-address"
      label={text.sessionUserAddress}
      description={text.sessionUserAddressDesc}
      fill
      control={
        <SettingsText
          label={text.sessionUserAddress}
          value={draft ?? profile?.name ?? ''}
          placeholder={text.sessionUserAddressPlaceholder}
          maxLength={32}
          disabled={!profile}
          onChange={setDraft}
          onCommit={commit}
          testId="v3-session-user-address"
        />
      }
      sub={
        <SettingsSubLine
          settingId="session-user-address-enabled"
          label={text.sessionUserAddressEnabled}
          description={text.sessionUserAddressEnabledDesc}
          control={
            <SettingsSwitch
              label={text.sessionUserAddressEnabled}
              checked={enabled}
              disabled={!profile}
              onChange={(on) => void patchSettings({ userAddressEnabled: on })}
              testId="v3-session-user-address-enabled"
            />
          }
        />
      }
    />
  )
}
