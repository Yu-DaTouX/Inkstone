import { useId, useState, type ReactElement } from 'react'
import type { PiCustomActionResult, PiEffectiveStackSnapshot, PiInstructionLayerView, PiProfilesView } from '../../../../../shared/pi-custom'
import { useT } from '../../../i18n'
import { ChevronRight, FolderOpen } from '../../../ui/icons'
import { cn } from '../../../ui-coss/cn'
import { Button } from '../coss/kit'
import { SettingsDialogBody, SettingsDialogFooter, SettingsField, SettingsFormDialog } from '../coss/dialogs'
import { ProfileMenu } from './ProfileMenu'
import { Entry, Group, IconAction, StatusBadge, Warn } from './rows'
import { useCapsText } from './text'

export type RunAction = (action: () => Promise<PiCustomActionResult>) => Promise<boolean>

const fileNameOf = (path: string): string => path.split(/[\\/]/).pop() ?? path
const folderOf = (path: string): string => path.slice(0, Math.max(0, path.length - fileNameOf(path).length - 1))

function sizeLabel(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`
}

function FileName({ scope, file }: { scope: string; file: string }): ReactElement {
  return <>{scope} <span className="ms-1 font-mono font-normal text-muted-foreground text-xs">{file}</span></>
}

export function InstructionsSection({ stack, profiles, run }: { stack: PiEffectiveStackSnapshot; profiles: PiProfilesView; run: RunAction }): ReactElement {
  const text = useCapsText()
  const [showSystem, setShowSystem] = useState(false)
  const [opening, setOpening] = useState('')
  const [editing, setEditing] = useState<{ layer: PiInstructionLayerView; original: string | null } | null>(null)
  const [cancelling, setCancelling] = useState(false)
  const systemId = useId()
  const scopeName = (scope: 'global' | 'project'): string => text(scope === 'global' ? 'scopeGlobal' : 'scopeProject')

  const edit = async (layer: PiInstructionLayerView): Promise<void> => {
    setOpening(layer.id)
    await run(async () => {
      const file = await window.yan.piCustom.readInstruction(layer.id, stack.cwd)
      if (file.ok) setEditing({ layer: { ...layer, path: file.path ?? layer.path }, original: file.content })
      return { ok: file.ok, error: file.error }
    })
    setOpening('')
  }

  const reveal = (path: string): void => void run(() => window.yan.piCustom.openPath(path, stack.cwd))

  const stateBadge = (layer: PiInstructionLayerView): ReactElement => {
    if (!layer.exists) return <span className="text-muted-foreground text-xs">{text('fileMissing')}</span>
    if (!layer.effective) {
      return (
        <span title={text(layer.scope === 'project' ? 'inactiveUntrusted' : 'inactiveReplaced')}>
          <StatusBadge tone="neutral">{text('inactive')}</StatusBadge>
        </span>
      )
    }
    return <span className="text-muted-foreground text-xs tabular-nums">{sizeLabel(layer.sizeBytes)}</span>
  }

  const row = (layer: PiInstructionLayerView): ReactElement => (
    <Entry
      key={layer.id}
      testId={`caps-instr-${layer.id}`}
      name={<FileName scope={scopeName(layer.scope)} file={layer.fileName} />}
      nameTitle={layer.path}
      meta={[layer.preview]}
      badge={stateBadge(layer)}
      actions={layer.exists ? <IconAction label={text('openFile')} icon={FolderOpen} onClick={() => reveal(layer.path)} /> : null}
      control={
        <Button variant="outline" size="sm" loading={opening === layer.id} disabled={!!opening} onClick={() => void edit(layer)} data-testid={`caps-instr-edit-${layer.id}`}>
          {text(layer.exists ? 'instructionsEdit' : 'createNew')}
        </Button>
      }
    />
  )

  const agents = stack.instructions.filter((layer) => layer.kind === 'agents')
  const system = stack.instructions.filter((layer) => layer.kind !== 'agents')
  const inUse = system.filter((layer) => layer.effective)
  const active = (['global', 'project'] as const).flatMap((scope) => {
    const profile = profiles.active[scope]
    return profile ? [{ scope, name: profile.name }] : []
  })

  return (
    <>
      <Group
        title={text('instructions')}
        settingId="caps-global-instructions"
        testId="caps-instructions"
        actions={<ProfileMenu stack={stack} profiles={profiles} run={run} />}
      >
        {agents.map(row)}
        {stack.inheritedInstructions.map((file) => (
          <Entry
            key={file.path}
            testId="caps-instr-inherited"
            name={<FileName scope={text('scopeParent')} file={fileNameOf(file.path)} />}
            nameTitle={file.path}
            meta={[<span key="path" className="font-mono">{folderOf(file.path)}</span>]}
            metaTitle={file.path}
            badge={<span className="text-muted-foreground text-xs tabular-nums">{sizeLabel(file.sizeBytes)}</span>}
            actions={<IconAction label={text('openFile')} icon={FolderOpen} onClick={() => reveal(file.path)} />}
          />
        ))}
        {active.map(({ scope, name }) => (
          <Entry
            key={scope}
            testId={`caps-profile-active-${scope}`}
            name={text('profileInUse', { name })}
            badge={<span className="text-muted-foreground text-xs">{scopeName(scope)}</span>}
            control={
              <Button
                variant="outline"
                size="sm"
                disabled={cancelling}
                title={text('profileCancelHint')}
                onClick={() => {
                  setCancelling(true)
                  void run(() => window.yan.piCustom.cancelProfile(scope, stack.cwd)).finally(() => setCancelling(false))
                }}
                data-testid={`caps-profile-cancel-${scope}`}
              >
                {text('profileCancel')}
              </Button>
            }
          />
        ))}
        <button
          type="button"
          className="flex min-h-10 w-full items-center gap-2 px-4 py-2 text-start text-foreground text-sm outline-none hover:bg-muted/40 focus-visible:shadow-(--ring-focus) last:rounded-b-[inherit]"
          aria-expanded={showSystem}
          aria-controls={systemId}
          onClick={() => setShowSystem((open) => !open)}
          data-testid="caps-instr-system-toggle"
        >
          <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', showSystem && 'rotate-90')} aria-hidden="true" />
          <span className="font-medium">{text('systemPrompt')}</span>
          <span className="min-w-0 truncate font-mono text-muted-foreground text-xs">
            {inUse.map((layer) => layer.fileName).join(' · ')}
          </span>
        </button>
        {showSystem ? <div className="flex flex-col divide-y divide-border" id={systemId}>{system.map(row)}</div> : null}
      </Group>
      {editing ? (
        <InstructionEditor
          title={`${scopeName(editing.layer.scope)} ${fileNameOf(editing.layer.path)}`}
          layer={editing.layer}
          original={editing.original}
          cwd={stack.cwd}
          run={run}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </>
  )
}

function InstructionEditor({ title, layer, original, cwd, run, onClose }: {
  title: string
  layer: PiInstructionLayerView
  original: string | null
  cwd: string
  run: RunAction
  onClose: () => void
}): ReactElement {
  const t = useT()
  const text = useCapsText()
  const [content, setContent] = useState(original ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const save = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const result = await window.yan.piCustom.saveInstruction(layer.id, content, original, cwd)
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

  const label = layer.kind === 'system' ? 'systemReplaceHint' : layer.kind === 'append' ? 'systemAppendHint' : 'instructionsContent'
  return (
    <SettingsFormDialog title={title} description={<span className="font-mono text-xs [overflow-wrap:anywhere]">{layer.path}</span>} size="lg" busy={busy} onClose={onClose}>
      <SettingsDialogBody className="gap-3">
        <SettingsField
          multiline
          autoFocus
          name="instructionContent"
          label={text(label)}
          placeholder={text('instructionsExample')}
          hint={original === null ? undefined : text('instructionsClearHint')}
          rows={16}
          value={content}
          onChange={setContent}
          disabled={busy}
          data-testid="caps-instr-content"
        />
        {error ? <Warn>{error}</Warn> : null}
      </SettingsDialogBody>
      <SettingsDialogFooter>
        <Button variant="ghost" disabled={busy} onClick={onClose}>{t('ui.cancel')}</Button>
        <Button loading={busy} disabled={busy || content === (original ?? '')} onClick={() => void save()} data-testid="caps-instr-save">{text('promptSave')}</Button>
      </SettingsDialogFooter>
    </SettingsFormDialog>
  )
}
