import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { shortProject } from '../../sidebar/sidebar-model'
import type { MemoryItem, ProjectMemoryAction, ProjectMemoryView } from '../../../../../shared/project-memory'
import { useI18n } from '../../../i18n'
import { useStore } from '../../../state/store'
import { BookOpen, ChevronDown, ChevronRight, Lock, Pencil, RefreshCw, Search } from '../../../ui/icons'
import { Badge, Button, Input, SettingsCard, SettingsLine, SettingsSelect, SettingsSwitch } from '../coss/kit'
import { memoryText, type MemoryText } from './memory-text'
import { MemoryDetails, MemoryEditor } from './MemoryDetails'

const OFF = 'none'
type Change = (action?: Exclude<ProjectMemoryAction, { action: 'inspect' }>, report?: (error: keyof MemoryText) => void) => Promise<boolean>
type Filter = 'all' | MemoryItem['kind']
const filters: Filter[] = ['all', 'note', 'episode', 'checkpoint']

export function MemorySettings(): ReactElement {
  const text = memoryText(useI18n().lang)
  const models = useStore(s => s.models)
  const [view, setView] = useState<ProjectMemoryView>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<keyof MemoryText>()
  const serial = useRef(0)
  const change: Change = useCallback(async (action, report = setError) => {
    const request = ++serial.current
    setBusy(true)
    setError(undefined)
    try {
      const next = await window.yan.projectMemory(action)
      if (request !== serial.current) return false
      setView(next)
      return true
    } catch (err) {
      if (request === serial.current) {
        const message = String(err)
        report(!action ? 'unavailable' : message.includes('Topic exists') ? 'duplicate' : message.includes('missing or changed') ? 'conflict' : 'changed')
      }
      return false
    } finally {
      if (request === serial.current) setBusy(false)
    }
  }, [])
  useEffect(() => { void change(); return () => { serial.current++ } }, [change])
  const disabled = busy || !!view?.readOnly
  const options = models.filter(m => m.provider !== 'antigravity' && !m.local).map(m => ({ value: `${m.provider}/${m.id}`, label: `${m.name} · ${m.provider}` }))
  if (view?.model && !options.some(o => o.value === view.model)) options.unshift({ value: view.model, label: view.model })
  return (
    <section className="flex min-w-0 flex-col gap-6" data-testid="v3-memory-settings">
      <SettingsCard settingId="memory-sharing" testId="project-memory">
        {view && <>
          <SettingsLine label={text.sharing} description={text.sharingHint} control={
            <SettingsSwitch testId="project-memory-toggle" label={text.sharing} checked={view.enabled} disabled={disabled}
              onChange={enabled => void change({ action: 'configure', enabled, model: '' })} />
          } />
          {view.enabled && <SettingsLine label={text.model} description={text.modelHint} fill control={
            <SettingsSelect label={text.model} testId="project-memory-model" disabled={disabled} value={view.model || OFF}
              options={[{ value: OFF, label: text.off }, ...options]}
              onChange={model => void change({ action: 'configure', enabled: true, model: model === OFF ? '' : model })} />
          } />}
          {view.readOnly && <p className="m-0 px-4 py-3 text-muted-foreground text-xs">{text.readonly}</p>}
        </>}
      </SettingsCard>
      <SettingsCard settingId="memory-library" testId="memory-library"
        title={<span className="flex items-center gap-2">{text.library}{view && <Badge size="sm" variant="secondary">{view.items.length}</Badge>}</span>}
        description={view?.model ? `${text.calls} ${view.callsToday}/12 · ${text.pending} ${view.pending} · ${text.failed} ${view.failed}` : undefined}
        actions={<Button variant="ghost" size="sm" disabled={busy} data-testid="memory-refresh" onClick={() => void change()}>
          <RefreshCw size={14} aria-hidden />{text.refresh}
        </Button>}>
        {error && <p className="m-0 px-4 py-3 text-destructive text-sm" role="alert">{text[error]}</p>}
        {!view && busy && <p role="status" className="m-0 p-4 text-muted-foreground text-sm">{text.loading}</p>}
        {view && <MemoryLibrary view={view} text={text} disabled={disabled} change={change} />}
      </SettingsCard>
    </section>
  )
}

function MemoryLibrary({ view, text, disabled, change }: {
  view: ProjectMemoryView; text: MemoryText; disabled: boolean; change: Change
}): ReactElement {
  const sessions = useStore(s => s.sessions)
  const names = useMemo(() => new Map(sessions.map(s => [s.id, s.title])), [sessions])
  const projects = useStore(s => s.settings?.projects)
  const aliases = useStore(s => s.settings?.projectNames)
  const sourceName = (item: ProjectMemoryView['items'][number]): string => {
    const project = projects?.find(p => item.sourceProjectId ? p.id === item.sourceProjectId : p.cwd === item.sourceCwd)
    const cwd = project?.cwd ?? item.sourceCwd
    return project?.name || aliases?.[cwd] || shortProject(cwd) || text.independent
  }
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [open, setOpen] = useState<string>()
  const [editing, setEditing] = useState<MemoryItem>()
  const needle = query.trim().toLowerCase()
  const items = view.items.filter(item => (filter === 'all' || item.kind === filter) && (!needle ||
    [item.title, item.text, ...item.anchors, item.sourceCwd, sourceName(item), item.sessionId, names.get(item.sessionId)].some(value => value?.toLowerCase().includes(needle))))
  const searchDisabled = items.some(i => i.id === editing?.id)
  if (!view.items.length) return (
    <div data-testid="memory-empty" className="flex flex-col items-center gap-1.5 px-6 py-8 text-center text-muted-foreground text-xs">
      <BookOpen size={20} aria-hidden />
      <span className="font-medium text-foreground text-sm">{text.empty}</span>
      {view.enabled ? text.emptyOn : text.emptyOff}
    </div>
  )
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        <div className="relative min-w-0 flex-[1_1_13rem]" data-testid="memory-search">
          <Search className="pointer-events-none absolute start-2.5 top-1/2 z-10 -translate-y-1/2 text-muted-foreground" size={14} aria-hidden />
          <Input type="search" size="sm" className="w-full *:ps-8" aria-label={text.search} placeholder={text.search}
            value={query} onValueChange={setQuery} disabled={searchDisabled} />
        </div>
        <div className="w-36 max-w-full *:w-full">
          <SettingsSelect<Filter> label={text.filter} testId="memory-filter" value={filter} disabled={searchDisabled} onChange={setFilter}
            options={filters.map(value => ({ value, label: text[value], testId: `memory-filter-${value}` }))} />
        </div>
      </div>
      {!items.length && <div className="flex flex-wrap items-center justify-center gap-2 p-6 text-muted-foreground text-sm">
        {text.noMatch}
        <Button size="sm" variant="ghost" onClick={() => { setQuery(''); setFilter('all') }}>{text.reset}</Button>
      </div>}
      {items.map(item => {
        const expanded = open === item.id
        const edit = editing?.id === item.id
        const Chevron = expanded ? ChevronDown : ChevronRight
        return (
          <article key={item.id} data-testid="memory-item" data-kind={item.kind} className="min-w-0 px-4 py-3">
            <div className="flex items-start gap-2">
              <button type="button" data-testid="memory-expand" aria-expanded={expanded} disabled={searchDisabled}
                className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 rounded-sm text-start disabled:cursor-default"
                onClick={() => setOpen(expanded ? undefined : item.id)}>
                <Chevron size={15} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
                    <Badge size="sm" variant="secondary">{text[item.kind]}</Badge>
                    {item.pinned && <span className="inline-flex items-center gap-1"><Lock size={12} aria-hidden />{text.locked}</span>}
                    {item.kind !== 'note' && item.version > 1 && <span>{text.edited}</span>}
                    <time dateTime={new Date(item.updatedAt).toISOString()}>{new Date(item.updatedAt).toLocaleString()}</time>
                  </span>
                  <span className={`w-full font-medium text-foreground text-sm ${expanded ? 'break-words' : 'truncate'}`} title={item.title}>{item.title}</span>
                  {!expanded && <span className="line-clamp-2 break-words text-muted-foreground text-sm">{item.text.slice(0, 240)}</span>}
                  <span data-testid="memory-source" className="w-full truncate text-muted-foreground text-xs" title={item.sourceCwd}>
                    {text.project} · {sourceName(item)}　/　{names.get(item.sessionId) || item.sessionId}
                  </span>
                </span>
              </button>
              {!edit && <Button size="sm" variant="ghost" data-testid="memory-edit" disabled={disabled || searchDisabled}
                onClick={() => { setOpen(item.id); setEditing(item) }}><Pencil size={13} aria-hidden />{text.edit}</Button>}
            </div>
            {edit ? <MemoryEditor item={editing} text={text} disabled={disabled} onCancel={() => setEditing(undefined)}
              onSave={async (fields, report) => {
                const ok = await change({ action: 'edit', id: editing.id, version: editing.version, pinned: editing.kind === 'note', ...fields }, report)
                if (ok) setEditing(undefined)
              }} /> : expanded && <MemoryDetails key={item.version} item={item} sourceCwd={item.sourceCwd} sessionTitle={names.get(item.sessionId)}
                text={text} disabled={disabled} change={change} />}
          </article>
        )
      })}
    </>
  )
}
