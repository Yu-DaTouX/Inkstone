import { useSyncExternalStore, type ReactElement } from 'react'
import { useI18n } from '../../../i18n'
import { useStore } from '../../../state/store'
import { filesHiddenStore } from '../../files/files-hidden'
import { filesText } from '../../files/files-text'
import { fileViewSettingsStore } from '../../preview/use-file-view-settings'
import { SettingsCard, SettingsLine, SettingsSwitch } from '../coss/kit'
import { settingsText } from '../settings-text'

const TEXT = {
  'zh-CN': {
    wrap: '代码自动换行',
    wrapDesc: '每块可单独切换。',
    whitespace: 'diff 忽略空白变更',
    whitespaceDesc: '只动了空格缩进的行不算改动。'
  },
  'en-US': {
    wrap: 'Word wrap',
    wrapDesc: 'Toggle per block.',
    whitespace: 'Hide whitespace changes',
    whitespaceDesc: 'Lines that only change spacing are hidden.'
  }
} as const

function reportSaveFailure(error: unknown): void {
  useStore.getState().notify('error', error instanceof Error ? error.message : String(error))
}

function SwitchLine({ settingId, label, description, checked, onChange, testId }: {
  settingId: string
  label: string
  description: string
  checked: boolean
  onChange: (next: boolean) => void
  testId: string
}): ReactElement {
  return (
    <SettingsLine
      settingId={settingId}
      label={label}
      description={description}
      control={<SettingsSwitch label={label} checked={checked} onChange={onChange} testId={testId} />}
    />
  )
}

export function CodeViewSettings(): ReactElement {
  const { lang } = useI18n()
  const text = TEXT[lang === 'en-US' ? 'en-US' : 'zh-CN']
  const labels = settingsText(lang)
  const files = filesText(lang)
  const codeWrap = useStore((s) => s.settings?.codeWrap !== false)
  const ignoreWhitespace = useStore((s) => s.settings?.diffIgnoreWhitespace === true)
  const patchSettings = useStore((s) => s.patchSettings)
  const hiddenStore = filesHiddenStore()
  const showHidden = useSyncExternalStore(hiddenStore.subscribe, hiddenStore.getSnapshot, hiddenStore.getSnapshot)
  const setWrap = (next: boolean): void => {
    fileViewSettingsStore().set('wordWrap', next)
    void patchSettings({ codeWrap: next ? undefined : false }).catch(reportSaveFailure)
  }

  return (
    <section className="flex min-w-0 flex-col gap-6" aria-label={labels.sectionCodeView} data-testid="v3-codeview-settings">
      <SettingsCard title={labels.groupCodeViewFiles}>
        <SwitchLine
          settingId="appearance-code-wrap"
          label={text.wrap}
          description={text.wrapDesc}
          checked={codeWrap}
          onChange={setWrap}
          testId="v3-code-wrap-toggle"
        />
        <SwitchLine
          settingId="appearance-diff-whitespace"
          label={text.whitespace}
          description={text.whitespaceDesc}
          checked={ignoreWhitespace}
          onChange={(next) => void patchSettings({ diffIgnoreWhitespace: next }).catch(reportSaveFailure)}
          testId="v3-diff-whitespace-toggle"
        />
        <SwitchLine
          settingId="appearance-files-show-hidden"
          label={files.showHidden}
          description={files.showHiddenDesc}
          checked={showHidden}
          onChange={(next) => hiddenStore.set(next)}
          testId="v3-files-show-hidden-toggle"
        />
      </SettingsCard>
    </section>
  )
}
