import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { shortProject } from '../../sidebar/sidebar-model'
import type { MemoryItem, ProjectMemoryAction, ProjectMemoryView } from '../../../../../shared/project-memory'
import type { SessionCluesResult, TimeClueBucket } from '../../../../../shared/time-clues'
import { useI18n } from '../../../i18n'
import { useStore } from '../../../state/store'
import { useUiV3 } from '../../../state/ui-v3'
import { BookOpen, ChevronRight, Folder, Globe, Lock, Pin, RefreshCw, Search } from '../../../ui/icons'
import { Badge, Button, Input, SettingsCard, SettingsLine, SettingsSelect, SettingsSwitch } from '../coss/kit'
import { memoryText, type MemoryText } from './memory-text'
import { MemoryDetails, MemoryEditor } from './MemoryDetails'

type Change = (action?: Exclude<ProjectMemoryAction, { action: 'inspect' }>, report?: (error: keyof MemoryText) => void) => Promise<boolean>
type Filter = 'all' | MemoryItem['kind']
const filters: Filter[] = ['all', 'preference', 'correction', 'note', 'checkpoint']

export function MemorySettings(): ReactElement {
  const text = memoryText(useI18n().lang)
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
  return (
    <section className="flex min-w-0 flex-col gap-6" data-testid="v3-memory-settings">
      <SettingsCard settingId="memory-sharing" testId="project-memory">
        {view && <>
          <SettingsLine label={text.sharing} description={text.sharingHint} control={
            <SettingsSwitch testId="project-memory-toggle" label={text.sharing} checked={view.enabled} disabled={disabled}
              onChange={enabled => void change({ action: 'configure', enabled })} />
          } />
          {view.readOnly && <p className="m-0 px-4 py-3 text-muted-foreground text-xs">{text.readonly}</p>}
          {view.enabled && <Resident profile={view.profile} text={text} />}
        </>}
      </SettingsCard>
      <CluesAndCandidatesCard text={text} disabled={disabled} change={change} />
      <SettingsCard settingId="memory-library" testId="memory-library"
        title={<span className="flex items-center gap-2">{text.library}{view && <Badge size="sm" variant="secondary">{view.items.length}</Badge>}</span>}
        description={view?.pending ? `${text.pending} ${view.pending}` : undefined}
        actions={<Button variant="ghost" size="icon-sm" disabled={busy} data-testid="memory-refresh" aria-label={text.refresh} title={text.refresh}
          onClick={() => void change()}><RefreshCw size={14} aria-hidden /></Button>}>
        {error && <p className="m-0 px-4 py-3 text-destructive text-sm" role="alert">{text[error]}</p>}
        {!view && busy && <p role="status" className="m-0 p-4 text-muted-foreground text-sm">{text.loading}</p>}
        {view && <MemoryLibrary view={view} text={text} disabled={disabled} change={change} />}
      </SettingsCard>
    </section>
  )
}

// The raw prompt text is for checking, not reading; keep it folded under one line.
function CluesAndCandidatesCard({ text, disabled, change }: { text: MemoryText; disabled: boolean; change: Change }): ReactElement {
  const [data, setData] = useState<SessionCluesResult | null>(null)
  const [promoted, setPromoted] = useState<Record<string, boolean>>({})
  const switchSession = useStore((s) => s.switchSession)

  const refresh = useCallback(() => {
    void window.yan.sessionTimeClues(30).then(setData).catch(() => setData({ clues: [], todos: [], terms: [] }))
  }, [])
  useEffect(() => { refresh() }, [refresh])

  const bucketLabel = (bucket: TimeClueBucket): string => {
    if (bucket === 'today') return text.bucketToday
    if (bucket === 'this-week') return text.bucketWeek
    if (bucket === 'next-week') return text.bucketNextWeek
    if (bucket === 'upcoming') return text.bucketUpcoming
    return text.bucketRecent
  }

  const jumpTo = (path: string): void => {
    useUiV3.getState().navigate({ name: 'chat' })
    void switchSession(path)
  }

  const promote = async (key: string, title: string, body: string, path: string, anchors: string[]): Promise<void> => {
    const ok = await change({ action: 'promote', title, text: body, kind: 'note', scope: 'global', anchors, sourceFile: path })
    if (ok) setPromoted((prev) => ({ ...prev, [key]: true }))
  }

  const total = (data?.clues.length ?? 0) + (data?.todos.length ?? 0) + (data?.terms.length ?? 0)
  return (
    <SettingsCard settingId="memory-clues" testId="memory-clues"
      title={<span className="flex items-center gap-2">{text.cluesTitle}{data && <Badge size="sm" variant="secondary">{total}</Badge>}</span>}
      description={text.cluesDesc}
      actions={<Button variant="ghost" size="icon-sm" aria-label={text.refresh} title={text.refresh} onClick={refresh}><RefreshCw size={14} aria-hidden /></Button>}>
      {data && total === 0 && <p className="m-0 px-4 py-4 text-muted-foreground text-xs">{text.cluesEmpty}</p>}
      {data && data.clues.length > 0 && (
        <div className="flex flex-col gap-2 px-4 py-3">
          <div className="font-medium text-muted-foreground text-xs">{text.cluesDates}</div>
          {data.clues.slice(0, 6).map((clue) => (
            <div key={clue.id} className="flex items-start justify-between gap-3 rounded-md bg-muted/30 px-3 py-2 text-xs">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <Badge size="sm" variant="secondary">{bucketLabel(clue.bucket)}</Badge>
                  <span className="font-medium text-foreground">{clue.date}</span>
                  <span className="text-muted-foreground">({clue.matched})</span>
                </div>
                <p className="m-0 mt-1 truncate text-muted-foreground" title={clue.excerpt}>{clue.excerpt}</p>
              </div>
              <Button size="sm" variant="ghost" onClick={() => jumpTo(clue.path)}>{text.openSource}</Button>
            </div>
          ))}
        </div>
      )}
      {data && data.todos.length > 0 && (
        <div className="flex flex-col gap-2 px-4 py-3">
          <div className="font-medium text-muted-foreground text-xs">{text.cluesTodos}</div>
          {data.todos.slice(0, 5).map((todo) => (
            <div key={todo.id} className="flex items-start justify-between gap-3 rounded-md bg-muted/30 px-3 py-2 text-xs">
              <div className="min-w-0 flex-1">
                <div className="font-medium text-foreground">{todo.title}</div>
                <p className="m-0 mt-0.5 text-muted-foreground">{todo.excerpt}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button size="sm" variant="ghost" onClick={() => jumpTo(todo.path)}>{text.openSource}</Button>
                <Button size="sm" variant="outline" disabled={disabled || promoted[todo.id]}
                  onClick={() => void promote(todo.id, todo.title, todo.excerpt, todo.path, ['todo'])}>
                  {promoted[todo.id] ? text.promoted : text.promote}
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
      {data && data.terms.length > 0 && (
        <div className="flex flex-col gap-2 px-4 py-3">
          <div className="font-medium text-muted-foreground text-xs">{text.cluesTerms}</div>
          {data.terms.slice(0, 6).map((term) => {
            const key = `term:${term.term}`
            return (
              <div key={key} className="flex items-start justify-between gap-3 rounded-md bg-muted/30 px-3 py-2 text-xs">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-foreground">{term.term}</span>
                    <Badge size="sm" variant="secondary">{term.occurrences}× · {term.sessions} chats</Badge>
                  </div>
                  <p className="m-0 mt-0.5 truncate text-muted-foreground" title={term.excerpt}>{term.excerpt}</p>
                </div>
                <Button size="sm" variant="outline" disabled={disabled || promoted[key]}
                  onClick={() => void promote(key, term.term, term.excerpt, term.path, [term.term])}>
                  {promoted[key] ? text.promoted : text.promote}
                </Button>
              </div>
            )
          })}
        </div>
      )}
    </SettingsCard>
  )
}

function Resident({ profile, text }: { profile: string; text: MemoryText }): ReactElement {
  if (!profile) return <p data-testid="memory-resident" className="m-0 px-4 py-3 text-muted-foreground text-xs">{text.residentEmpty}</p>
  return (
    <details data-testid="memory-resident" className="group px-4 py-3">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 text-muted-foreground text-xs [&::-webkit-details-marker]:hidden">
        <ChevronRight size={13} className="shrink-0 transition-transform group-open:rotate-90" aria-hidden />
        <span className="text-foreground">{text.resident}</span>
        <span>· {profile.length} {text.chars}</span>
      </summary>
      <p className="m-0 mt-2 text-muted-foreground text-xs">{text.residentHint}</p>
      <p data-testid="memory-profile" className="m-0 mt-2 max-h-60 select-text overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 px-3 py-2 text-muted-foreground text-xs leading-relaxed">{profile}</p>
    </details>
  )
}

const stamp = (at: number): string => new Date(at).toLocaleString(undefined, { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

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
  const kinds = view.items.some(i => i.kind === 'episode') ? [...filters, 'episode' as const] : filters
  // The legacy-summary option disappears with its last entry; fall back instead of showing an empty list.
  const active = kinds.includes(filter) ? filter : 'all'
  const items = view.items.filter(item => (active === 'all' || item.kind === active) && (!needle ||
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
          <SettingsSelect<Filter> label={text.filter} testId="memory-filter" value={active} disabled={searchDisabled} onChange={setFilter}
            options={kinds.map(value => ({ value, label: text[value], testId: `memory-filter-${value}` }))} />
        </div>
      </div>
      {!items.length && <div className="flex flex-wrap items-center justify-center gap-2 p-6 text-muted-foreground text-sm">
        {text.noMatch}
        <Button size="sm" variant="ghost" onClick={() => { setQuery(''); setFilter('all') }}>{text.reset}</Button>
      </div>}
      {items.map(item => {
        const expanded = open === item.id
        const edit = editing?.id === item.id
        const summary = item.kind === 'checkpoint' || item.kind === 'episode'
        return (
          <article key={item.id} data-testid="memory-item" data-kind={item.kind} className="min-w-0 px-4 py-3">
            <button type="button" data-testid="memory-expand" aria-expanded={expanded} disabled={searchDisabled}
              className="flex w-full min-w-0 cursor-pointer items-start gap-2 rounded-sm text-start disabled:cursor-default"
              onClick={() => { setOpen(expanded ? undefined : item.id); if (expanded) setEditing(undefined) }}>
              <ChevronRight size={15} className={`mt-0.5 shrink-0 text-muted-foreground transition-transform duration-(--dur-2) ease-(--ease-linear) ${expanded ? 'rotate-90' : ''}`} aria-hidden />
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className={`w-full font-medium text-foreground text-sm ${expanded ? 'break-words' : 'truncate'}`} title={item.title}>{item.title}</span>
                {!edit && <span className={`select-text whitespace-pre-wrap break-words text-muted-foreground text-sm ${expanded ? 'text-foreground' : 'line-clamp-2'}`}>
                  {expanded ? item.text : item.text.slice(0, 240)}
                </span>}
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-xs">
                  <Badge size="sm" variant="secondary">{text[item.kind]}</Badge>
                  {item.resident && <span data-testid="memory-resident-tag" className="inline-flex items-center gap-1" title={text.residentTip}><Pin size={12} aria-hidden />{text.residentTag}</span>}
                  {!summary && item.scope === 'global' && <span className="inline-flex items-center gap-1"><Globe size={12} aria-hidden />{text.global}</span>}
                  {item.pinned && <span className="inline-flex items-center gap-1"><Lock size={12} aria-hidden />{text.locked}</span>}
                  {summary && item.version > 1 && <span>{text.edited}</span>}
                  <span data-testid="memory-source" className="inline-flex min-w-0 items-center gap-1" title={item.sourceCwd}>
                    <Folder size={12} className="shrink-0" aria-hidden /><span className="truncate">{sourceName(item)}</span>
                  </span>
                  <time dateTime={new Date(item.updatedAt).toISOString()}>{stamp(item.updatedAt)}</time>
                </span>
              </span>
            </button>
            {edit ? <MemoryEditor item={editing} text={text} disabled={disabled} onCancel={() => setEditing(undefined)}
              onSave={async (fields, report) => {
                const ok = await change({ action: 'edit', id: editing.id, version: editing.version, ...fields }, report)
                if (ok) setEditing(undefined)
              }} /> : expanded && <MemoryDetails key={item.version} item={item} sourceCwd={item.sourceCwd} sessionTitle={names.get(item.sessionId)}
                text={text} disabled={disabled || searchDisabled} change={change} onEdit={() => setEditing(item)} />}
          </article>
        )
      })}
    </>
  )
}
