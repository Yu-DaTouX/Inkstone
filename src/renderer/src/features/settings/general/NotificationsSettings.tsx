import { useEffect, useState, type ReactElement, type ReactNode } from 'react'
import { Volume2 } from '../../../ui/icons'
import { useI18n, useT } from '../../../i18n'
import type { SoundEvent, SoundSettings } from '../../../../../shared/ipc'
import { useStore } from '../../../state/store'
import { Button, IconButton, Notice, Switch } from '../../../ui'
import { previewSound } from '../../../lib/sound'
import { generalText } from './general-text'
import { DEFAULT_SOUND_SETTINGS, mergeSound } from './general-model'
import { SettingsGroup, SettingsRange, SettingsRow } from '../root/controls'
import { settingsText } from '../settings-text'

const EVENT_KEYS: readonly { id: SoundEvent; textKey: 'notifEventDone' | 'notifEventQuestion' | 'notifEventError' }[] = [
  { id: 'done', textKey: 'notifEventDone' },
  { id: 'question', textKey: 'notifEventQuestion' },
  { id: 'error', textKey: 'notifEventError' }
]


type SoundRow = 'enabled' | 'volume' | 'notifications' | SoundEvent

function modelRef(): { model?: { provider: string; id: string } } {
  const model = useStore.getState().session?.model
  return model ? { model: { provider: model.provider, id: model.id } } : {}
}

export function NotificationsSettings(): ReactElement {
  const { lang } = useI18n()
  const t = useT()
  const text = generalText(lang)
  const labels = settingsText(lang)
  const sound = useStore((s) => s.settings?.sound) ?? DEFAULT_SOUND_SETTINGS
  const subagentNotify = useStore((s) => s.settings?.subagentNotify !== false)
  const patchSettings = useStore((s) => s.patchSettings)
  const notify = useStore((s) => s.notify)
  const [draft, setDraft] = useState<number | null>(null)
  const [failed, setFailed] = useState<Partial<Record<SoundRow, boolean>>>({})
  const shown = draft ?? sound.volume

  useEffect(() => {
    setDraft(null)
  }, [sound.volume])

  const write = async (row: SoundRow, patch: Partial<SoundSettings>): Promise<void> => {
    const latest = useStore.getState().settings?.sound ?? DEFAULT_SOUND_SETTINGS
    try {
      await patchSettings({ sound: mergeSound(latest, patch) })
      setFailed((current) => current[row] ? { ...current, [row]: false } : current)
    } catch {
      setFailed((current) => current[row] ? current : { ...current, [row]: true })
    }
  }

  const description = (row: SoundRow, detail?: string): ReactNode => failed[row] ? (
    <>
      {detail}
      <Notice variant="hint" tone="fail" compact>{t('state.error.settingsSaveFailed')}</Notice>
    </>
  ) : detail

  const commitVolume = (value: number): void => {
    if (value === sound.volume) {
      setDraft(null)
      return
    }
    void write('volume', { volume: value }).finally(() => setDraft((current) => (current === value ? null : current)))
    previewSound('done', value)
  }

  return (
    <section className="settings-section" data-testid="v3-notifications-settings">
      <SettingsGroup title={labels.groupNotifSound}>
        <SettingsRow settingId="notifications-sound" label={text.notifSound} description={description('enabled', text.notifSoundDesc)}>
          <Switch
            aria-label={text.notifSound}
            isSelected={sound.enabled}
            onChange={(on) => void write('enabled', { enabled: on })}
            data-testid="v3-notif-sound"
          />
        </SettingsRow>

        <SettingsRow nested settingId="notifications-volume" label={text.notifVolume} description={description('volume')}>
          <div data-no-peek style={{ display: 'contents' }}>
          <SettingsRange
            label={text.notifVolume}
            min={0}
            max={1}
            step={0.05}
            value={shown}
            format={(value) => `${Math.round(value * 100)}%`}
            unit="fraction"
            disabled={!sound.enabled}
            testId="v3-notif-volume"
            onChange={setDraft}
            onChangeEnd={commitVolume}
          />
          </div>
        </SettingsRow>

        <SettingsRow
          settingId="notifications-system"
          label={text.notifSystem}
          description={description('notifications', text.notifSystemDesc)}
        >
          <Switch
            aria-label={text.notifSystem}
            isSelected={sound.notifications}
            onChange={(on) => void write('notifications', { notifications: on })}
            data-testid="v3-notif-system"
          />
        </SettingsRow>

        <SettingsRow settingId="notifications-test" label={text.notifSystemTestLabel} description={text.notifSystemHelp}>
          <Button
            variant="secondary"
            data-testid="v3-notif-system-test"
            onPress={() =>
              void window.yan
                .notifyAttention({ kind: 'question', title: text.notifSystemTestLabel, body: text.notifSystemHelp, ...modelRef() })
                .catch((error) => notify('error', String(error)))
            }
          >
            {text.notifSystemTest}
          </Button>
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={labels.groupNotifEvents}>
        {EVENT_KEYS.map((event) => (
          <SettingsRow key={event.id} settingId={`notifications-event-${event.id}`} label={text[event.textKey]} description={description(event.id)}>
            <IconButton
              aria-label={`${text.notifPreview} · ${text[event.textKey]}`}
              isDisabled={!sound.enabled}
              data-testid={`v3-notif-preview-${event.id}`}
              onPress={() => previewSound(event.id, sound.volume)}
            >
              <Volume2 size={16} />
            </IconButton>
            <Switch
              aria-label={text[event.textKey]}
              isSelected={sound.events?.[event.id] ?? true}
              isDisabled={!sound.enabled}
              onChange={(on) => void write(event.id, { events: { ...sound.events, [event.id]: on } })}
              data-testid={`v3-notif-event-${event.id}`}
            />
          </SettingsRow>
        ))}
        <SettingsRow
          settingId="session-subagent-notify"
          label={text.sessionSubagentNotify}
          description={text.sessionSubagentNotifyDesc}
        >
          <Switch
            aria-label={text.sessionSubagentNotify}
            isSelected={subagentNotify}
            onChange={(on) => void patchSettings({ subagentNotify: on })}
            data-testid="v3-session-subagent-notify"
          />
        </SettingsRow>
      </SettingsGroup>
    </section>
  )
}
