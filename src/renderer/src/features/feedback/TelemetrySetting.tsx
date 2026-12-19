import { useState, type ReactElement } from 'react'
import { useI18n } from '../../i18n'
import { useStore } from '../../state/store'
import { Button, SettingsLine, SettingsSwitch } from '../settings/coss/kit'
import { feedbackText } from './feedback-text'

export function TelemetrySetting(): ReactElement {
  const { lang } = useI18n()
  const text = feedbackText(lang)
  const enabled = useStore((s) => s.settings?.telemetry !== false)
  const patchSettings = useStore((s) => s.patchSettings)
  const [detail, setDetail] = useState(false)
  return (
    <SettingsLine
      settingId="about-telemetry"
      label={text.telemetryLabel}
      description={
        <>
          {text.telemetryDesc}
          <Button variant="ghost" size="xs" className="ms-1 align-baseline text-muted-foreground" aria-expanded={detail} onClick={() => setDetail((open) => !open)} data-testid="v3-telemetry-detail">
            {text.telemetryMore}
          </Button>
          {detail ? <span className="mt-1 block">{text.telemetryDetail}</span> : null}
        </>
      }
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
