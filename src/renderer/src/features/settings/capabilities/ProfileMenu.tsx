import { useState, type ReactElement } from 'react'
import type { PiEffectiveStackSnapshot, PiProfilesView } from '../../../../../shared/pi-custom'
import { THINKING_LEVELS } from '../../../../../shared/thinking-levels'
import { useT } from '../../../i18n'
import { ChevronDown, Plus, Trash2 } from '../../../ui/icons'
import {
  Menu, MenuCheckboxItem, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuSeparator, MenuSub, MenuSubPopup, MenuSubTrigger, MenuTrigger
} from '../../../ui-coss/menu'
import { Button, SettingsSelect } from '../coss/kit'
import { SettingsDialogBody, SettingsDialogFooter, SettingsField, SettingsFormDialog } from '../coss/dialogs'
import type { RunAction } from './InstructionsSection'
import { Warn } from './rows'
import { useCapsText } from './text'

export function ProfileMenu({ stack, profiles, run }: { stack: PiEffectiveStackSnapshot; profiles: PiProfilesView; run: RunAction }): ReactElement {
  const text = useCapsText()
  const [busy, setBusy] = useState(false)
  const [creating, setCreating] = useState(false)
  const custom = profiles.profiles.filter((profile) => !profile.builtin)
  const perform = (action: Parameters<RunAction>[0]): void => {
    setBusy(true)
    void run(action).finally(() => setBusy(false))
  }

  const group = (scope: 'global' | 'project'): ReactElement => {
    const blocked = scope === 'project' && !stack.projectTrusted
    return (
      <MenuGroup key={scope}>
        <MenuGroupLabel>{text(blocked ? 'scopeProjectUntrusted' : scope === 'global' ? 'scopeGlobal' : 'scopeProject')}</MenuGroupLabel>
        {profiles.profiles.map((profile) => {
          const active = profiles.active[scope]?.id === profile.id
          return (
            <MenuCheckboxItem
              key={profile.id}
              id={`profile-${scope}-${profile.id}`}
              checked={active}
              disabled={blocked && !active}
              title={profile.description}
              onCheckedChange={() => perform(() => active
                ? window.yan.piCustom.cancelProfile(scope, stack.cwd)
                : window.yan.piCustom.applyProfile(profile.id, scope, stack.cwd))}
            >
              {profile.name}
            </MenuCheckboxItem>
          )
        })}
      </MenuGroup>
    )
  }

  return (
    <>
      <Menu>
        <MenuTrigger
          render={
            <Button variant="outline" size="sm" loading={busy} disabled={busy} data-testid="caps-profiles">
              {text('profiles')}
              <ChevronDown className="size-3.5" aria-hidden="true" />
            </Button>
          }
        />
        <MenuPopup align="end" className="w-56" testId="caps-profiles-menu">
          {group('global')}
          {stack.cwd ? <><MenuSeparator />{group('project')}</> : null}
          <MenuSeparator />
          <MenuItem id="profile-create" icon={<Plus />} onClick={() => setCreating(true)}>{text('profileCreate')}</MenuItem>
          {custom.length > 0 ? (
            <MenuSub>
              <MenuSubTrigger id="profile-delete" icon={<Trash2 />}>{text('profileDelete')}</MenuSubTrigger>
              <MenuSubPopup>
                {custom.map((profile) => (
                  <MenuItem key={profile.id} id={`profile-delete-${profile.id}`} tone="danger" onClick={() => perform(() => window.yan.piCustom.deleteProfile(profile.id))}>
                    {profile.name}
                  </MenuItem>
                ))}
              </MenuSubPopup>
            </MenuSub>
          ) : null}
        </MenuPopup>
      </Menu>
      {creating ? <ProfileForm run={run} onClose={() => setCreating(false)} /> : null}
    </>
  )
}

function ProfileForm({ run, onClose }: { run: RunAction; onClose: () => void }): ReactElement {
  const t = useT()
  const text = useCapsText()
  const [name, setName] = useState('')
  const [thinking, setThinking] = useState('')
  const [append, setAppend] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const save = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const result = await window.yan.piCustom.saveProfile({
        id: '',
        name: name.trim(),
        description: '',
        ...(thinking ? { defaultThinkingLevel: thinking } : {}),
        ...(append.trim() ? { appendSystem: append.trim() } : {})
      })
      if (!result.ok) {
        setError(result.error ?? text('actionFailed'))
        return
      }
      onClose()
      await run(async () => result)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingsFormDialog title={text('profileCreate')} busy={busy} onClose={onClose}>
      <SettingsDialogBody className="gap-3">
        <SettingsField autoFocus name="profileName" label={text('assetName')} value={name} onChange={setName} maxLength={60} disabled={busy} data-testid="caps-profile-name" />
        <div className="flex flex-col gap-1.5">
          <span className="font-medium text-sm">{text('profileThinking')}</span>
          <SettingsSelect
            label={text('profileThinking')}
            value={thinking}
            disabled={busy}
            onChange={setThinking}
            options={[{ value: '', label: text('profileUnchanged') }, ...THINKING_LEVELS.map((level) => ({ value: level, label: level }))]}
          />
        </div>
        <SettingsField multiline rows={6} name="profileAppend" label={text('profileAppend')} value={append} onChange={setAppend} disabled={busy} data-testid="caps-profile-append" />
        {error ? <Warn>{error}</Warn> : null}
      </SettingsDialogBody>
      <SettingsDialogFooter>
        <Button variant="ghost" disabled={busy} onClick={onClose}>{t('ui.cancel')}</Button>
        <Button loading={busy} disabled={busy || !name.trim() || (!thinking && !append.trim())} onClick={() => void save()} data-testid="caps-profile-save">{text('promptSave')}</Button>
      </SettingsDialogFooter>
    </SettingsFormDialog>
  )
}
