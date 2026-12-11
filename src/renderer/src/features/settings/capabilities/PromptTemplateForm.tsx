import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react'
import { useStore } from '../../../state/store'
import { useT } from '../../../i18n'
import { Button } from '../coss/kit'
import { SettingsDialogBody, SettingsDialogFooter, SettingsField, SettingsFormDialog } from '../coss/dialogs'
import { Meta, Warn } from './rows'
import { useCapsText } from './text'

export function PromptTemplateForm({
  runnerId,
  sessionId,
  onClose,
  onCreated
}: {
  runnerId: string | null
  sessionId?: string
  onClose(): void
  onCreated(): void
}): ReactElement {
  const text = useCapsText()
  const t = useT()
  const [name, setName] = useState('')
  const [content, setContent] = useState('')
  const [savedPath, setSavedPath] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const active = useRef(true)
  const inFlight = useRef(false)

  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])

  const isCurrent = (): boolean => {
    const state = useStore.getState()
    return active.current && state.activeRunnerId === runnerId && state.session?.sessionId === sessionId
  }

  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (inFlight.current || !isCurrent()) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    let path = savedPath
    const templateName = name.trim()
    try {
      if (!path) {
        const result = await window.yan.capabilities.createPromptTemplate({ name: templateName, content: content.trim() })
        if (!isCurrent()) return
        if (!result.ok || !result.path) {
          setError(result.error ?? text('promptSaveFailed'))
          return
        }
        path = result.path
        setSavedPath(path)
      }
      if (!sessionId) {
        useStore.getState().notify('info', text('promptSavedNoSession'))
        onCreated()
        return
      }
      const result = await window.yan.nativeSession({ action: 'reload', expectedSessionId: sessionId })
      if (!isCurrent()) return
      if (!result.ok) {
        setError(text('promptSavedReloadFailed', { error: result.error ?? text('loadFailed') }))
        return
      }
      await useStore.getState().reloadCommands()
      if (!isCurrent()) return
      if (!useStore.getState().commands.some(command => command.source === 'prompt' && command.name === templateName)) {
        setError(text('promptSavedReloadFailed', { error: text('promptNotLoaded', { name: templateName }) }))
        return
      }
      useStore.getState().notify('info', text('promptCreated', { name: templateName }))
      onCreated()
    } catch (cause) {
      if (!isCurrent()) return
      const message = cause instanceof Error ? cause.message : String(cause)
      setError(path ? text('promptSavedReloadFailed', { error: message }) : message)
    } finally {
      inFlight.current = false
      if (isCurrent()) setBusy(false)
    }
  }

  return (
    <SettingsFormDialog title={text('promptCreate')} description={text('promptCreateHint')} busy={busy} onClose={onClose}>
      <form className="flex min-h-0 flex-col" onSubmit={save} data-testid="caps-prompt-create-form">
        <SettingsDialogBody className="gap-4">
          <SettingsField
            autoFocus
            label={text('promptName')}
            hint={text('promptNameHint')}
            placeholder="translate"
            name="templateName"
            required
            maxLength={64}
            value={name}
            onChange={setName}
            disabled={busy || !!savedPath}
            data-testid="caps-prompt-create-name"
          />
          <SettingsField
            multiline
            label={text('promptContent')}
            placeholder={text('promptContentPlaceholder')}
            name="templateContent"
            required
            rows={6}
            maxLength={64_000}
            value={content}
            onChange={setContent}
            disabled={busy || !!savedPath}
            data-testid="caps-prompt-create-content"
          />
          {savedPath ? <Meta title={savedPath}>{text('promptSavedLocation', { path: savedPath })}</Meta> : null}
          {error ? <Warn>{error}</Warn> : null}
        </SettingsDialogBody>
        <SettingsDialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t(savedPath ? 'set.close' : 'ui.cancel')}
          </Button>
          <Button
            type="submit"
            loading={busy}
            disabled={busy || !name.trim() || !content.trim()}
            data-testid="caps-prompt-create-save"
          >
            {text(savedPath ? 'promptRetryReload' : 'promptSave')}
          </Button>
        </SettingsDialogFooter>
      </form>
    </SettingsFormDialog>
  )
}
