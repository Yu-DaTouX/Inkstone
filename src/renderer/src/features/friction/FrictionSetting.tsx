import type { ReactElement } from 'react'
import { useI18n } from '../../i18n'
import { useStore } from '../../state/store'
import { Button, SettingsLine, SettingsSwitch } from '../settings/coss/kit'

const TEXT = {
  'zh-CN': {
    label: '记录界面问题',
    desc: 'Ctrl+Alt+F 保存最近一分钟的界面，异常时自动保存；7 天后清理。',
    open: '打开文件夹'
  },
  'en-US': {
    label: 'Record UI friction',
    desc: 'Ctrl+Alt+F saves the last minute of UI, glitches save on their own; cleared after 7 days.',
    open: 'Open folder'
  }
} as const

export function FrictionSetting(): ReactElement {
  const { lang } = useI18n()
  const text = TEXT[lang === 'en-US' ? 'en-US' : 'zh-CN']
  const enabled = useStore((s) => s.settings?.frictionRecorder === true)
  const patchSettings = useStore((s) => s.patchSettings)
  return (
    <SettingsLine
      settingId="about-friction"
      label={text.label}
      description={text.desc}
      control={
        <>
          {enabled ? (
            <Button variant="outline" size="sm" data-testid="v3-friction-open" onClick={() => void window.yan.friction.openFolder().catch(() => undefined)}>
              {text.open}
            </Button>
          ) : null}
          <SettingsSwitch
            label={text.label}
            checked={enabled}
            onChange={(on) => void patchSettings({ frictionRecorder: on }).catch(() => undefined)}
            testId="v3-friction-toggle"
          />
        </>
      }
    />
  )
}
