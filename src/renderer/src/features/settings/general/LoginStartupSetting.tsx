import { useEffect, useState, type ReactElement } from 'react'
import { useI18n } from '../../../i18n'
import { useStore } from '../../../state/store'
import { Switch } from '../../../ui'
import { SettingsRow } from '../root/controls'
import { generalText } from './general-text'

export function LoginStartupSetting(): ReactElement {
  const { lang } = useI18n()
  const text = generalText(lang)
  const [enabled, setEnabled] = useState<boolean | null | 'failed'>()
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let active = true
    void window.yan.loginStartup().then(
      (value) => { if (active) setEnabled(value) },
      () => { if (active) setEnabled('failed') }
    )
    return () => { active = false }
  }, [])

  const save = async (value: boolean): Promise<void> => {
    setSaving(true)
    try {
      setEnabled(await window.yan.loginStartup(value))
    } catch {
      useStore.getState().notify('error', text.loginStartupSaveFailed)
    } finally {
      setSaving(false)
    }
  }

  return (
    <SettingsRow
      settingId="login-startup"
      label={text.loginStartup}
      description={enabled === null ? text.loginStartupUnsupported : enabled === 'failed' ? text.loginStartupReadFailed : text.loginStartupDesc}
    >
      <Switch
        aria-label={text.loginStartup}
        isSelected={enabled === true}
        isDisabled={typeof enabled !== 'boolean' || saving}
        onChange={(value) => void save(value)}
        data-testid="v3-login-startup"
      />
    </SettingsRow>
  )
}
