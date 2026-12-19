import { useState, type ReactElement } from 'react'
import { useT } from '../../../i18n'
import { useStore } from '../../../state/store'
import { Button } from '../coss/kit'
import { SettingsDialogBody, SettingsDialogFooter, SettingsField, SettingsFormDialog } from '../coss/dialogs'
import { Entry, Group, Panel, Warn } from './rows'
import { useCapsText } from './text'

export function GlobalInstructions(): ReactElement {
  const text = useCapsText()
  const t = useT()
  const [original, setOriginal] = useState<string | null>()
  const [content, setContent] = useState('')
  const [busy, setBusy] = useState<'load' | 'save'>()
  const [error, setError] = useState('')
  const close = (): void => {
    setOriginal(undefined)
    setContent('')
    setError('')
  }
  const run = async (action: 'load' | 'save'): Promise<void> => {
    if (busy) return
    setBusy(action)
    setError('')
    const api = window.yan.capabilities
    try {
      if (action === 'load') {
        const value = await api.readGlobalInstructions()
        setOriginal(value)
        setContent(value ?? '')
      } else if (original !== undefined) {
        await api.saveGlobalInstructions(content, original)
        close()
        useStore.getState().notify('info', text('instructionsSaved'))
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(undefined)
    }
  }
  return (
    <Panel label={text('instructions')}>
      <Group title={text('instructions')} settingId="caps-global-instructions">
        <Entry name="AGENTS.md" meta={[text('instructionsHint')]} actions={
          <Button variant="outline" loading={busy === 'load'} onClick={() => void run('load')} data-testid="global-instructions-edit">
            {text('instructionsEdit')}
          </Button>
        } />
        {original === undefined && error ? <Warn>{error}</Warn> : null}
      </Group>
      {original !== undefined ? (
        <SettingsFormDialog title={text('instructions')} description={text('instructionsHint')} busy={!!busy} onClose={close}>
          <SettingsDialogBody className="gap-3">
            <SettingsField multiline autoFocus name="globalInstructions" label={text('instructionsContent')}
              placeholder={text('instructionsExample')} rows={10} maxLength={64_000} value={content}
              onChange={setContent} disabled={!!busy} data-testid="global-instructions-content" />
            {error ? <Warn>{error}</Warn> : null}
          </SettingsDialogBody>
          <SettingsDialogFooter>
            <Button variant="ghost" disabled={!!busy} onClick={close}>{t('ui.cancel')}</Button>
            <Button loading={busy === 'save'} disabled={!!busy || content === (original ?? '')}
              onClick={() => void run('save')} data-testid="global-instructions-save">{text('promptSave')}</Button>
          </SettingsDialogFooter>
        </SettingsFormDialog>
      ) : null}
    </Panel>
  )
}
