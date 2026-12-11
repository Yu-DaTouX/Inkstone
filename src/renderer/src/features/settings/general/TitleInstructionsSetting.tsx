import { useState, type ReactElement } from 'react'
import { useI18n } from '../../../i18n'
import { useStore } from '../../../state/store'
import { SettingsLine, SettingsText } from '../coss/kit'
import { generalText } from './general-text'

const MAX_CHARS = 300

export function TitleInstructionsSetting(): ReactElement {
  const { lang } = useI18n()
  const text = generalText(lang)
  const saved = useStore((s) => s.settings?.titleInstructions ?? '')
  const patchSettings = useStore((s) => s.patchSettings)
  const [draft, setDraft] = useState<string | null>(null)

  const commit = (): void => {
    if (draft === null) return
    const next = draft.trim()
    if (next === (useStore.getState().settings?.titleInstructions ?? '')) {
      setDraft(null)
      return
    }
    void patchSettings({ titleInstructions: next || undefined }).then(() => {
      setDraft((value) => (value === draft ? null : value))
    }).catch(() => {})
  }

  return (
    <SettingsLine
      settingId="session-title-instructions"
      label={text.sessionTitleInstructions}
      description={text.sessionTitleInstructionsDesc}
      fill
      control={
        <SettingsText
          label={text.sessionTitleInstructions}
          value={draft ?? saved}
          placeholder={text.sessionTitleInstructionsPlaceholder}
          maxLength={MAX_CHARS}
          onChange={setDraft}
          onCommit={commit}
          testId="v3-session-title-instructions"
        />
      }
    />
  )
}
