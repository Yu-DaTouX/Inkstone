import type { ReactElement } from 'react'
import { useT } from '../../../i18n'
import { useStore } from '../../../state/store'
import { SettingsLine, SettingsSegmented, SettingsSwitch } from '../coss/kit'

/** Codemode 和可视化回答两行，放在本机工具卡片里 */
export function AgentToolSwitches(): ReactElement {
  const t = useT()
  const codemode = useStore((s) => s.settings?.codemode ?? 'auto')
  const visualAnswers = useStore((s) => s.settings?.visualAnswers !== false)
  const patchSettings = useStore((s) => s.patchSettings)
  return (
    <>
      <SettingsLine
        settingId="caps-tools-codemode"
        testId="cap-agent-switches"
        label={<span title={`${t('cap.codemodeHint')}\n${t('cap.codemodeAuto')}：${t('cap.codemodeAutoHint')}`}>{t('cap.codemodeTitle')}</span>}
        description={t('cap.codemodeDesc')}
        fill
        control={
          <SettingsSegmented
            label={t('cap.codemodeTitle')}
            value={codemode}
            onChange={(value) => void patchSettings({ codemode: value })}
            options={[
              { value: 'auto', label: t('cap.codemodeAuto'), testId: 'cap-codemode-auto' },
              { value: 'on', label: t('cap.codemodeOn'), testId: 'cap-codemode-on' },
              { value: 'off', label: t('cap.codemodeOff'), testId: 'cap-codemode-off' }
            ]}
          />
        }
      />
      <SettingsLine
        settingId="caps-tools-visual-answers"
        label={t('picker.visual')}
        description={t('picker.visualDesc')}
        control={<SettingsSwitch label={t('picker.visual')} checked={visualAnswers} onChange={(on) => void patchSettings({ visualAnswers: on })} testId="cap-visual-answers-switch" />}
      />
    </>
  )
}
