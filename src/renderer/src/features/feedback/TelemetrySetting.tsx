import type { ReactElement } from 'react'
import { useI18n } from '../../i18n'
import { useStore } from '../../state/store'
import { SettingsLine, SettingsSwitch } from '../settings/coss/kit'
import { feedbackText } from './feedback-text'

export function TelemetrySetting(): ReactElement {
  const { lang } = useI18n()
  const text = feedbackText(lang)
  const enabled = useStore((s) => s.settings?.telemetry !== false)
  const patchSettings = useStore((s) => s.patchSettings)
  return (
    <SettingsLine
      settingId="about-telemetry"
      label={text.telemetryLabel}
      description={text.telemetryDesc}
      control={
        <SettingsSwitch
          label={text.telemetryLabel}
          checked={enabled}
          onChange={(on) => void patchSettings({ telemetry: on }).catch(() => undefined)}
          testId="v3-telemetry-toggle"
        />
      }
    />
  )
}
