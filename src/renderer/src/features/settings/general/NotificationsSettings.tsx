import { useEffect, useState, type ReactElement, type ReactNode } from 'react'
import { Volume2 } from '../../../ui/icons'
import { useI18n, useT } from '../../../i18n'
import type { SoundEvent, SoundSettings } from '../../../../../shared/ipc'
import { useStore } from '../../../state/store'
import { previewSound } from '../../../lib/sound'
import { generalText } from './general-text'
import { DEFAULT_SOUND_SETTINGS, mergeSound } from './general-model'
import { Button, SettingsCard, SettingsInlineAlert, SettingsLine, SettingsSlider, SettingsSubLine, SettingsSwitch } from '../coss/kit'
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
      <SettingsInlineAlert>{t('state.error.settingsSaveFailed')}</SettingsInlineAlert>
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
      <SettingsCard title={labels.groupNotifSound}>
        <SettingsLine
          settingId="notifications-sound"
          label={text.notifSound}
          description={description('enabled', text.notifSoundDesc)}
          control={
            <SettingsSwitch
              label={text.notifSound}
              checked={sound.enabled}
              onChange={(on) => void write('enabled', { enabled: on })}
              testId="v3-notif-sound"
            />
          }
          subOpen={sound.enabled}
          sub={
            <SettingsSubLine
              settingId="notifications-volume"
              label={text.notifVolume}
              description={description('volume')}
              fill
              control={
                <SettingsSlider
                  label={text.notifVolume}
                  min={0}
                  max={1}
                  step={0.05}
                  value={shown}
                  format={(value) => `${Math.round(value * 100)}%`}
                  disabled={!sound.enabled}
                  testId="v3-notif-volume"
                  onChange={setDraft}
                  onChangeEnd={commitVolume}
                />
              }
            />
          }
        />
        <SettingsLine
          settingId="notifications-system"
          label={text.notifSystem}
          description={description('notifications', text.notifSystemDesc)}
          control={
            <SettingsSwitch
              label={text.notifSystem}
              checked={sound.notifications}
              onChange={(on) => void write('notifications', { notifications: on })}
              testId="v3-notif-system"
            />
          }
        />
        <SettingsLine
          settingId="notifications-test"
          label={text.notifSystemTestLabel}
          description={text.notifSystemHelp}
          control={
            <Button
              variant="outline"
              size="sm"
              data-testid="v3-notif-system-test"
              onClick={() =>
                void window.yan
                  .notifyAttention({ kind: 'question', title: text.notifSystemTestLabel, body: text.notifSystemHelp, ...modelRef() })
                  .catch((error) => notify('error', String(error)))
              }
            >
              {text.notifSystemTest}
            </Button>
          }
        />
      </SettingsCard>

      <SettingsCard title={labels.groupNotifEvents}>
        {EVENT_KEYS.map((event) => (
          <SettingsLine
            key={event.id}
            settingId={`notifications-event-${event.id}`}
            label={text[event.textKey]}
            description={description(event.id)}
            control={
              <>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`${text.notifPreview} · ${text[event.textKey]}`}
                  disabled={!sound.enabled}
                  data-testid={`v3-notif-preview-${event.id}`}
                  onClick={() => previewSound(event.id, sound.volume)}
                >
                  <Volume2 size={14} />
                </Button>
                <SettingsSwitch
                  label={text[event.textKey]}
                  checked={sound.events?.[event.id] ?? true}
                  disabled={!sound.enabled}
                  onChange={(on) => void write(event.id, { events: { ...sound.events, [event.id]: on } })}
                  testId={`v3-notif-event-${event.id}`}
                />
              </>
            }
          />
        ))}
        <SettingsLine
          settingId="session-subagent-notify"
          label={text.sessionSubagentNotify}
          description={text.sessionSubagentNotifyDesc}
          control={
            <SettingsSwitch
              label={text.sessionSubagentNotify}
              checked={subagentNotify}
              onChange={(on) => void patchSettings({ subagentNotify: on })}
              testId="v3-session-subagent-notify"
            />
          }
        />
      </SettingsCard>
    </section>
  )
}
