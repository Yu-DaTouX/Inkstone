import type { ReactElement } from 'react'
import { useI18n } from '../../../i18n'
import { useStore } from '../../../state/store'
import { SettingsCard, SettingsLine, SettingsSegmented, SettingsSubLine, SettingsSwitch } from '../coss/kit'
import { settingsText } from '../settings-text'
import { generalText } from './general-text'
import { LoginStartupSetting } from './LoginStartupSetting'
import { CloseActionSetting } from '../../window/CloseActionSetting'

type SendKeyChoice = 'enter' | 'ctrlEnter'

function reportSaveFailure(error: unknown): void {
  useStore.getState().notify('error', error instanceof Error ? error.message : String(error))
}

export function GeneralSettings(): ReactElement {
  const { lang, setLang } = useI18n()
  const text = settingsText(lang)
  const general = generalText(lang)
  const settings = useStore((s) => s.settings)
  const patchSettings = useStore((s) => s.patchSettings)
  const timeFormat = settings?.timeFormat ?? 'auto'
  const sendKey: SendKeyChoice = settings?.sendKey === 'ctrlEnter' ? 'ctrlEnter' : 'enter'
  const keepAwakeAlways = settings?.keepAwake === true
  const keepAwake = keepAwakeAlways || settings?.keepAwakeWhileWorking !== false
  const keepAwakeBattery = settings?.keepAwakeOnBattery !== false

  return (
    <section className="flex min-w-0 flex-col gap-6" aria-label={text.sectionGeneral} data-testid="v3-general-settings">
      <SettingsCard title={text.groupAppearanceInput}>
        <SettingsLine
          settingId="appearance-language"
          label={text.language}
          fill
          control={
            <SettingsSegmented
              label={text.language}
              value={lang}
              options={[
                { value: 'zh-CN', label: '中文' },
                { value: 'en-US', label: 'English' }
              ]}
              onChange={(value) => {
                setLang(value)
                void patchSettings({ lang: value }).catch(reportSaveFailure)
              }}
            />
          }
        />

        <SettingsLine
          settingId="appearance-send-key"
          label={general.appearanceSendKey}
          description={general.appearanceSendKeyDesc}
          fill
          control={
            <SettingsSegmented
              label={general.appearanceSendKey}
              value={sendKey}
              options={[
                { value: 'enter', label: general.appearanceSendKeyEnter, testId: 'v3-send-key-enter' },
                { value: 'ctrlEnter', label: general.appearanceSendKeyCtrl, testId: 'v3-send-key-ctrl' }
              ]}
              onChange={(value) => void patchSettings({ sendKey: value }).catch(reportSaveFailure)}
            />
          }
        />

        <SettingsLine
          settingId="appearance-time-format"
          label={text.timeFormat}
          fill
          control={
            <SettingsSegmented
              label={text.timeFormat}
              value={timeFormat}
              options={[
                { value: 'auto', label: text.timeFormatAuto, testId: 'v3-time-format-auto' },
                { value: 'h12', label: text.timeFormat12, testId: 'v3-time-format-12' },
                { value: 'h23', label: text.timeFormat24, testId: 'v3-time-format-24' }
              ]}
              onChange={(value) => void patchSettings({ timeFormat: value === 'auto' ? undefined : value }).catch(reportSaveFailure)}
            />
          }
        />
      </SettingsCard>

      <SettingsCard title={text.groupGeneralSystem}>
        <LoginStartupSetting />
        <CloseActionSetting />
        <SettingsLine
          settingId="keep-awake-always"
          label={general.keepAwakeAlways}
          description={general.keepAwakeAlwaysDesc}
          control={
            <SettingsSwitch
              label={general.keepAwakeAlways}
              checked={keepAwakeAlways}
              onChange={(on) => void patchSettings({ keepAwake: on })}
              testId="v3-keep-awake-always"
            />
          }
        />
        <SettingsLine
          settingId="session-keep-awake"
          label={general.sessionKeepAwake}
          description={general.sessionKeepAwakeDesc}
          control={
            <SettingsSwitch
              label={general.sessionKeepAwake}
              checked={keepAwake}
              disabled={keepAwakeAlways}
              onChange={(on) => void patchSettings({ keepAwakeWhileWorking: on })}
              testId="v3-session-keep-awake"
            />
          }
          subOpen={keepAwake}
          sub={
            <SettingsSubLine
              settingId="session-keep-awake-battery"
              label={general.sessionKeepAwakeBattery}
              control={
                <SettingsSwitch
                  label={general.sessionKeepAwakeBattery}
                  checked={keepAwakeBattery}
                  disabled={!keepAwake}
                  onChange={(on) => void patchSettings({ keepAwakeOnBattery: on })}
                  testId="v3-session-keep-awake-battery"
                />
              }
            />
          }
        />
      </SettingsCard>
    </section>
  )
}
