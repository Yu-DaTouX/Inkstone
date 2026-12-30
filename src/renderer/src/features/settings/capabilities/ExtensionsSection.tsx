import { useState, type ReactElement } from 'react'
import type { PiEffectiveStackSnapshot, PiLocalExtensionView } from '../../../../../shared/pi-custom'
import { FolderOpen, Plus } from '../../../ui/icons'
import { SettingsSwitch } from '../coss/kit'
import { CreateAssetDialog } from './CreateAssetDialog'
import type { RunAction } from './InstructionsSection'
import { PackagesPanel } from './PackagesPanel'
import { Entry, IconAction, MainAction, Panel, StatusBadge } from './rows'
import { useCapsText } from './text'

const pathKey = (path: string): string => path.replaceAll('\\', '/').toLowerCase()

export function ExtensionsSection({ stack, run, refresh }: { stack: PiEffectiveStackSnapshot | null; run: RunAction; refresh: () => Promise<void> }): ReactElement {
  const text = useCapsText()
  const [busy, setBusy] = useState('')
  const [creating, setCreating] = useState(false)
  const cwd = stack?.cwd ?? ''
  const local = stack?.localExtensions ?? []
  const skipped = new Map((stack?.skippedExtensions ?? []).map((item) => [pathKey(item.path), item]))
  const localKeys = new Set(local.map((item) => pathKey(item.path)))
  const others = [...skipped].filter(([key]) => !localKeys.has(key)).map(([, item]) => item)

  const toggle = async (item: PiLocalExtensionView, enable: boolean): Promise<void> => {
    setBusy(item.path)
    await run(() => window.yan.piCustom.toggleLocalExtension(item.path, enable, cwd))
    setBusy('')
  }

  const failed = <StatusBadge tone="fail">{text('extensionNotLoaded')}</StatusBadge>
  const rows = local.length + others.length > 0 ? (
    <div className="flex flex-col divide-y divide-border" data-testid="caps-local-extensions">
      {others.map((item) => (
        <Entry key={item.path} name={item.path.split(/[\\/]/).pop()} nameTitle={item.path} meta={[item.reason]} badge={failed} testId="caps-ext-skipped" />
      ))}
      {local.map((item) => {
        const problem = item.enabled ? skipped.get(pathKey(item.path)) : undefined
        return (
          <Entry
            key={item.id}
            testId="caps-local-extension"
            name={item.name}
            nameTitle={item.path}
            meta={[text(item.scope === 'global' ? 'scopeGlobal' : 'scopeProject'), problem?.reason]}
            badge={problem ? failed : undefined}
            actions={
              <IconAction label={text('skillReveal')} icon={FolderOpen} onClick={() => void run(() => window.yan.piCustom.openPath(item.path, cwd))} testId="caps-ext-reveal" />
            }
            control={item.toggleable ? (
              <SettingsSwitch label={text('mcpToggleLabel', { name: item.name })} checked={item.enabled} disabled={!!busy} onChange={(on) => void toggle(item, on)} testId="caps-ext-toggle" />
            ) : undefined}
          />
        )
      })}
    </div>
  ) : null

  return (
    <Panel label={text('extensions')}>
      <PackagesPanel
        mode="installed"
        extra={rows}
        onReload={refresh}
        actions={<MainAction icon={Plus} onClick={() => setCreating(true)} testId="caps-ext-create">{text('createNew')}</MainAction>}
      />
      {creating ? <CreateAssetDialog kind="extension" cwd={cwd} run={run} onClose={() => setCreating(false)} /> : null}
    </Panel>
  )
}
