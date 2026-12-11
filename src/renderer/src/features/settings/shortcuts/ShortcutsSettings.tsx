import { useCallback, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react'
import { RotateCcw } from '../../../ui/icons'
import { useI18n, useT } from '../../../i18n'
import { useStore } from '../../../state/store'
import {
  applyShortcutOverrides,
  findShortcutConflicts,
  shortcutOverridesFromSettings,
  type ShortcutId,
  type ShortcutOverrides
} from '../../../app/shortcuts'
import { shortcutText } from '../../commands/shortcut-text'
import { Button, SettingsCard, SettingsInlineAlert, SettingsKeys, SettingsLine } from '../coss/kit'
import { bindingFromKeyStroke, clearShortcutOverrides, rebindShortcut } from './bindings'
import { shortcutsText } from './shortcuts-text'
import { settingsText } from '../settings-text'

function FixedKeys({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <span className="flex h-7 items-center gap-2">
      <span className="text-muted-foreground text-xs">{label}</span>
      {children}
    </span>
  )
}

interface RecordingNotice {
  id: ShortcutId
  text: string
}

export function ShortcutsSettings(): ReactElement {
  const { lang } = useI18n()
  const t = useT()
  const text = shortcutsText(lang)
  const names = shortcutText(lang)
  const settings = useStore((s) => s.settings)
  const patchSettings = useStore((s) => s.patchSettings)

  const [recordingId, setRecordingId] = useState<ShortcutId | null>(null)
  const [notice, setNotice] = useState<RecordingNotice | null>(null)

  const overrides: ShortcutOverrides = useMemo(() => shortcutOverridesFromSettings(settings), [settings])
  const defs = useMemo(() => applyShortcutOverrides(overrides), [overrides])
  const conflicts = useMemo(() => findShortcutConflicts(defs), [defs])
  const hasOverrides = Object.keys(overrides).length > 0
  const groups = useMemo(() => {
    const general: typeof defs = []
    const panels: typeof defs = []
    const split: typeof defs = []
    for (const def of defs) {
      if (def.id.startsWith('split')) split.push(def)
      else if (def.id === 'openTerminal' || def.id === 'toggleWorkspace' || def.id.startsWith('workspace')) panels.push(def)
      else general.push(def)
    }
    return { general, panels, split }
  }, [defs])

  const persist = useCallback(
    (next: ShortcutOverrides) => {
      void patchSettings({ shortcutOverrides: next })
    },
    [patchSettings]
  )

  useEffect(() => {
    if (!recordingId) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setRecordingId(null)
        setNotice(null)
        return
      }
      if (event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat) return
      const tokens = bindingFromKeyStroke({
        key: event.key,
        ctrl: event.ctrlKey,
        meta: event.metaKey,
        alt: event.altKey,
        shift: event.shiftKey,
        composing: event.isComposing,
        altGraph: typeof event.getModifierState === 'function' ? event.getModifierState('AltGraph') : false
      })
      if (!tokens) return
      const result = rebindShortcut(recordingId, tokens, overrides)
      if (result.ok) {
        persist(result.overrides)
        setRecordingId(null)
        setNotice(null)
        return
      }
      const conflictName = result.conflictId ? names.purposes[result.conflictId] : ''
      setNotice({
        id: recordingId,
        text:
          result.reason === 'conflict'
            ? text.conflictWith.replace('{name}', conflictName)
            : result.reason === 'unmodified'
              ? text.needModifier
              : text.emptyBinding
      })
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [recordingId, overrides, persist, names, text])

  const renderRow = (def: (typeof defs)[number], prefix?: string): ReactElement => {
    const modified = overrides[def.id] !== undefined
    const recording = recordingId === def.id
    const rowNotice = notice?.id === def.id ? notice.text : null
    const purpose = names.purposes[def.purposeKey]
    const rest = prefix && purpose.startsWith(prefix) ? purpose.slice(prefix.length) : ''
    const label = rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : purpose
    return (
      <SettingsLine
        key={def.id}
        label={label}
        testId={`v3-shortcut-${def.id}`}
        data={{ modified: modified ? '1' : '0' }}
        description={
          modified || rowNotice ? (
            <>
              {modified ? text.modified : null}
              {rowNotice ? (
                <SettingsInlineAlert>
                  <span role="status" data-testid={`v3-shortcut-notice-${def.id}`}>{rowNotice}</span>
                </SettingsInlineAlert>
              ) : null}
            </>
          ) : undefined
        }
        control={
          def.rebindable ? (
            <>
              {modified ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`${text.restoreDefault} · ${purpose}`}
                  data-testid={`v3-shortcut-reset-${def.id}`}
                  onClick={() => persist(clearShortcutOverrides(overrides, def.id))}
                >
                  <RotateCcw size={14} />
                </Button>
              ) : null}
              <Button
                variant={recording ? 'default' : 'outline'}
                size="sm"
                className="min-w-24"
                disabled={recordingId !== null && !recording}
                data-testid={`v3-shortcut-record-${def.id}`}
                aria-label={`${text.recording} · ${purpose}`}
                onClick={() => {
                  setRecordingId(recording ? null : def.id)
                  setNotice(null)
                }}
              >
                {recording ? text.recording : <SettingsKeys keys={def.keys} inButton />}
              </Button>
            </>
          ) : (
            <FixedKeys label={text.fixed}>
              <SettingsKeys keys={def.keys} />
            </FixedKeys>
          )
        }
      />
    )
  }

  return (
    <section className="flex min-w-0 flex-col gap-6" aria-label={settingsText(lang).sectionShortcuts} data-testid="v3-shortcuts-settings">
      <SettingsCard
        title={settingsText(lang).groupShortcutsApp}
        description={text.note}
        settingId="shortcuts-keys"
        actions={
          <span data-setting-id="shortcuts-reset-all">
            <Button
              variant="outline"
              size="sm"
              disabled={!hasOverrides}
              data-testid="v3-shortcut-reset-all"
              onClick={() => {
                persist({})
                setRecordingId(null)
                setNotice(null)
              }}
            >
              {text.restoreAll}
            </Button>
          </span>
        }
      >
        {groups.general.map((def) => renderRow(def))}
      </SettingsCard>

      <SettingsCard title={t('set.shortcutsGroupPanels')}>{groups.panels.map((def) => renderRow(def))}</SettingsCard>

      <SettingsCard title={t('set.shortcutsGroupSplit')}>{groups.split.map((def) => renderRow(def, t('set.shortcutsSplitPrefix')))}</SettingsCard>

      <SettingsCard title={text.composerTitle} description={text.composerNote} settingId="shortcuts-composer">
        <SettingsLine
          label={t('sheet.inputSteer')}
          testId="v3-shortcut-composer-steer"
          control={
            <FixedKeys label={text.fixed}>
              <SettingsKeys keys={['Enter']} />
            </FixedKeys>
          }
        />
        <SettingsLine
          label={t('sheet.inputQueue')}
          testId="v3-shortcut-composer-queue"
          control={
            <FixedKeys label={text.fixed}>
              <SettingsKeys keys={['Ctrl', 'Q']} />
              <span className="text-muted-foreground text-xs">{text.or}</span>
              <SettingsKeys keys={['Alt', 'Enter']} />
            </FixedKeys>
          }
        />
      </SettingsCard>

      {conflicts.length ? (
        <p className="m-0 text-destructive-foreground text-xs" role="status" data-testid="v3-shortcut-conflicts">
          {text.conflictFound.replace('{list}', conflicts.join(', '))}
        </p>
      ) : null}
    </section>
  )
}
