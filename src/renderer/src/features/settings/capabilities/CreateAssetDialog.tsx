import { useState, type ReactElement } from 'react'
import { useT } from '../../../i18n'
import { Button, SettingsSegmented } from '../coss/kit'
import { SettingsDialogBody, SettingsDialogFooter, SettingsField, SettingsFormDialog } from '../coss/dialogs'
import type { RunAction } from './InstructionsSection'
import { Warn } from './rows'
import { useCapsText } from './text'

/** 新建技能或本地扩展：生成模板文件，成功后打开它。 */
export function CreateAssetDialog({ kind, cwd, run, onClose, onCreated }: {
  kind: 'extension' | 'skill'
  cwd: string
  run: RunAction
  onClose: () => void
  onCreated?: () => void
}): ReactElement {
  const t = useT()
  const text = useCapsText()
  const [scope, setScope] = useState<'global' | 'project'>('global')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const create = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const request = { scope, cwd, name: name.trim(), description: description.trim() }
      const result = kind === 'extension'
        ? await window.yan.piCustom.createLocalExtension(request)
        : await window.yan.piCustom.createLocalSkill(request)
      if (!result.ok) {
        setError(result.error ?? text('actionFailed'))
        return
      }
      onClose()
      onCreated?.()
      await run(async () => result)
      if (result.path) await run(async () => ({ ...await window.yan.piCustom.openPath(result.path!, cwd), message: undefined }))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingsFormDialog title={text(kind === 'extension' ? 'extensionCreate' : 'skillCreate')} busy={busy} onClose={onClose}>
      <SettingsDialogBody className="gap-3">
        {cwd ? (
          <SettingsSegmented
            label={text('assetScope')}
            value={scope}
            onChange={setScope}
            options={[{ value: 'global', label: text('scopeGlobal') }, { value: 'project', label: text('scopeProject') }]}
          />
        ) : null}
        <SettingsField
          autoFocus
          name="assetName"
          label={text('assetName')}
          hint={text(kind === 'extension' ? 'extensionNameHint' : 'skillNameHint')}
          value={name}
          onChange={setName}
          maxLength={64}
          disabled={busy}
          data-testid="caps-asset-name"
        />
        <SettingsField name="assetDescription" label={text('assetDescription')} value={description} onChange={setDescription} disabled={busy} data-testid="caps-asset-description" />
        {error ? <Warn>{error}</Warn> : null}
      </SettingsDialogBody>
      <SettingsDialogFooter>
        <Button variant="ghost" disabled={busy} onClick={onClose}>{t('ui.cancel')}</Button>
        <Button loading={busy} disabled={busy || !name.trim()} onClick={() => void create()} data-testid="caps-asset-create">{text('assetCreate')}</Button>
      </SettingsDialogFooter>
    </SettingsFormDialog>
  )
}
