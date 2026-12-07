import { useState, type ReactElement } from 'react'
import { useI18n } from '../../../i18n'
import { useStore } from '../../../state/store'
import { TextField } from '../../../ui'
import { SettingsRow } from '../root/controls'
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
    <SettingsRow settingId="session-title-instructions" label={text.sessionTitleInstructions} description={text.sessionTitleInstructionsDesc}>
      <TextField
        aria-label={text.sessionTitleInstructions}
        value={draft ?? saved}
        placeholder={text.sessionTitleInstructionsPlaceholder}
        maxLength={MAX_CHARS}
        onChange={setDraft}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.target instanceof HTMLInputElement) event.target.blur()
        }}
        data-testid="v3-session-title-instructions"
      />
    </SettingsRow>
  )
}
