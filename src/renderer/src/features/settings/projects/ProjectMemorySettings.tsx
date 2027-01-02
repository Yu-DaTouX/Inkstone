import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { shortProject } from '../../sidebar/sidebar-model'
import type { MemoryCandidate, MemoryCategory, ProjectMemoryAction, ProjectMemoryView } from '../../../../../shared/project-memory'
import type { ModelInfo } from '../../../../../shared/ipc'
import { openSessionCitation } from '../../session/open-session'
import { useI18n } from '../../../i18n'
import { singularizeOne } from '../../../../../shared/ui-lang'
import { useStore } from '../../../state/store'
import { ArrowUpRight, BookOpen, ChevronRight, Lock, Plus, RefreshCw, RotateCcw, Search } from '../../../ui/icons'
import { Checkbox } from '../../../ui/Checkbox'
import { Textarea } from '../../../ui-coss/textarea'
import { Badge, Button, Input, SettingsCard, SettingsLine, SettingsSelect, SettingsSwitch } from '../coss/kit'
import { projectOf } from './memory-project'
import { memoryText, type MemoryText } from './memory-text'
import { MemoryDetails, MemoryEditor } from './MemoryDetails'

type Change = (action?: Exclude<ProjectMemoryAction, { action: 'inspect' }>, report?: (error: keyof MemoryText) => void) => Promise<boolean>

export function MemorySettings({ onPending }: { onPending?: (count: number) => void }): ReactElement {
  const { lang } = useI18n()
  const text = memoryText(lang)
  const settings = useStore((s) => s.settings)
  const patchSettings = useStore((s) => s.patchSettings)
  const projects = useMemo(() => (settings?.projects ?? []).filter((p) => !p.archived), [settings?.projects])
  const aliases = settings?.projectNames

  const [view, setView] = useState<ProjectMemoryView>()
  const [busy, setBusy] = useState(false)
  const [organizing, setOrganizing] = useState(false)
  const [error, setError] = useState<keyof MemoryText>()
  const [organizeError, setOrganizeError] = useState<string>()
  const [showExcludePicker, setShowExcludePicker] = useState(false)
  const [adding, setAdding] = useState(false)
  const [models, setModels] = useState<ModelInfo[]>([])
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
        report(!action ? 'unavailable' : message.includes('Topic exists') || message.includes('Already remembered') ? 'duplicate' : message.includes('missing or changed') ? 'conflict' : 'changed')
      }
      return false
    } finally {
      if (request === serial.current) setBusy(false)
    }
  }, [])

  useEffect(() => {
    void change()
    void window.yan?.listModels?.().then((list) => setModels(Array.isArray(list) ? list : [])).catch(() => undefined)
    return () => { serial.current++ }
  }, [change])

  const pending = view?.pending
  useEffect(() => { if (pending !== undefined) onPending?.(pending) }, [pending, onPending])

  const disabled = busy || !!view?.readOnly
  const historyEnabled = settings?.historySearchEnabled !== false
  const excludedIds = settings?.historySearchExcludedProjects ?? []
  const autoOrganize = settings?.memoryAutoOrganize === true
  const organizeModel = settings?.memoryOrganizeModel ?? ''

  const toggleExcluded = (projectId: string, checked: boolean): void => {
    const next = checked
      ? [...new Set([...excludedIds, projectId])]
      : excludedIds.filter((id) => id !== projectId)
    void patchSettings({ historySearchExcludedProjects: next })
  }

  const runOrganizeNow = async (): Promise<void> => {
    setOrganizeError(undefined)
    if (!organizeModel) {
      setOrganizeError(text.organizeNeedModel)
      return
    }
    setOrganizing(true)
    try {
      const next = await window.yan.projectMemory({ action: 'organize.now', model: organizeModel })
      setView(next)
    } catch (err) {
      setOrganizeError(err instanceof Error ? err.message : String(err))
    } finally {
      setOrganizing(false)
    }
  }

  const projectLabel = (p: { id: string; name?: string; cwd: string }): string =>
    p.name || aliases?.[p.cwd] || shortProject(p.cwd) || p.cwd

  const modelOptions = useMemo(() => {
    const seen = new Set<string>()
    const opts: Array<{ value: string; label: string }> = [{ value: '', label: text.organizeModelNone }]
    for (const m of models) {
      const value = `${m.provider}/${m.id}`
      if (seen.has(value)) continue
      seen.add(value)
      opts.push({ value, label: `${m.name || m.id} (${m.provider})` })
    }
    if (organizeModel && !seen.has(organizeModel)) {
      opts.push({ value: organizeModel, label: organizeModel })
    }
    return opts
  }, [models, organizeModel, text.organizeModelNone])

  return (
    <section className="flex min-w-0 flex-col gap-6" data-testid="v3-memory-settings">
      {/* 卡片一：双开关（查阅历史会话 + 记住我的习惯） */}
      <SettingsCard settingId="memory-sharing" testId="project-memory">
        <SettingsLine
          label={text.historySearch}
          description={text.historySearchHint}
          control={
            <SettingsSwitch
              testId="memory-history-search-toggle"
              label={text.historySearch}
              checked={historyEnabled}
              disabled={!!view?.readOnly}
              onChange={(checked) => void patchSettings({ historySearchEnabled: checked })}
            />
          }
        />
        {historyEnabled && (
          <div className="border-border/50 border-t px-4 py-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-muted-foreground">
                {text.excludeProjectsLabel}
                <button
                  type="button"
                  data-testid="memory-exclude-projects-btn"
                  className="cursor-pointer font-medium text-foreground underline-offset-2 hover:underline"
                  onClick={() => setShowExcludePicker((prev) => !prev)}
                >
                  {excludedIds.length > 0
                    ? singularizeOne(text.excludeProjectsSelected.replace('{count}', String(excludedIds.length)))
                    : text.excludeProjectsPick}
                </button>
              </span>
            </div>
            {showExcludePicker && (
              <div className="mt-2.5 flex flex-col gap-2 rounded-md bg-muted/30 p-3" data-testid="memory-exclude-projects-list">
                {projects.length === 0 ? (
                  <span className="text-muted-foreground">{text.excludeProjectsEmpty}</span>
                ) : (
                  projects.map((project) => (
                    <Checkbox
                      key={project.id}
                      isSelected={excludedIds.includes(project.id)}
                      onChange={(checked) => toggleExcluded(project.id, checked)}
                    >
                      <span className="text-xs text-foreground">{projectLabel(project)}</span>
                    </Checkbox>
                  ))
                )}
                <p className="m-0 text-muted-foreground text-[11px]">{text.excludeProjectsNote}</p>
              </div>
            )}
          </div>
        )}
        <div className="border-border/50 border-t">
          {view && (
            <>
              <SettingsLine
                label={text.sharing}
                description={text.sharingHint}
                control={
                  <SettingsSwitch
                    testId="project-memory-toggle"
                    label={text.sharing}
                    checked={view.enabled}
                    disabled={disabled}
                    onChange={(enabled) => void change({ action: 'configure', enabled })}
                  />
                }
              />
              {view.readOnly && <p className="m-0 px-4 py-3 text-muted-foreground text-xs">{text.readonly}</p>}
              {view.enabled && <Resident profile={view.profile} text={text} />}
            </>
          )}
        </div>
      </SettingsCard>

      {/* 卡片二：待确认 + 整理 */}
      <SettingsCard
        settingId="memory-pending"
        testId="memory-pending"
        title={
          <span className="flex items-center gap-2">
            {text.pendingTitle}
            {view && <Badge size="sm" variant="secondary" data-testid="memory-pending-count">{view.candidates.length}</Badge>}
          </span>
        }
        description={text.pendingDesc}
        actions={
          <Button
            size="sm"
            variant="outline"
            data-testid="memory-organize-now"
            disabled={disabled || organizing || !!view?.organize?.running}
            onClick={() => void runOrganizeNow()}
          >
            {organizing || view?.organize?.running ? text.organizing : text.organizeNow}
          </Button>
        }
      >
        {organizeError && (
          <p className="m-0 px-4 py-2 text-destructive text-xs" role="alert">{organizeError}</p>
        )}
        {view?.organize?.lastSkippedReason === 'quota_low' && (
          <p className="m-0 px-4 py-2 text-muted-foreground text-xs">{text.organizeSkippedLowQuota}</p>
        )}
        {view?.organize?.lastError && !organizeError && (
          <p className="m-0 px-4 py-2 text-muted-foreground text-xs">
            {text.organizeSkippedError.replace('{error}', view.organize.lastError)}
          </p>
        )}
        {view && view.candidates.length === 0 ? (
          <p className="m-0 px-4 py-4 text-muted-foreground text-xs" data-testid="memory-pending-empty">{text.pendingEmpty}</p>
        ) : (
          <div className="divide-y divide-border/50">
            {(view?.candidates ?? []).map((candidate) => (
              <CandidateRow key={candidate.id} candidate={candidate} text={text} disabled={disabled} change={change} />
            ))}
          </div>
        )}
        <div className="border-border/50 border-t">
          <SettingsLine
            label={text.autoOrganize}
            description={text.autoOrganizeHint}
            control={
              <SettingsSwitch
                testId="memory-auto-organize-toggle"
                label={text.autoOrganize}
                checked={autoOrganize}
                disabled={!!view?.readOnly}
                onChange={(checked) => void patchSettings({ memoryAutoOrganize: checked })}
              />
            }
          />
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 pb-3 text-xs">
            <span className="text-muted-foreground">{text.organizeModel}</span>
            <div className="w-64 max-w-full *:w-full">
              <SettingsSelect<string>
                label={text.organizeModel}
                testId="memory-organize-model"
                value={organizeModel}
                disabled={!!view?.readOnly}
                onChange={(value) => {
                  setOrganizeError(undefined)
                  void patchSettings({ memoryOrganizeModel: value || undefined })
                }}
                options={modelOptions}
              />
            </div>
          </div>
          <p className="m-0 px-4 pb-3 text-[11px] text-muted-foreground">{text.organizeModelQuotaHint}</p>
        </div>
      </SettingsCard>

      {/* 卡片三：砚对你的了解 */}
      <SettingsCard
        settingId="memory-library"
        testId="memory-library"
        title={
          <span className="flex items-center gap-2">
            {text.libraryTitle}
            {view && <Badge size="sm" variant="secondary">{view.items.length}</Badge>}
          </span>
        }
        actions={
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              data-testid="memory-add-btn"
              disabled={disabled}
              onClick={() => setAdding((prev) => !prev)}
            >
              <Plus size={14} aria-hidden />{text.addOne}
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={busy}
              data-testid="memory-refresh"
              aria-label={text.refresh}
              title={text.refresh}
              onClick={() => void change()}
            >
              <RefreshCw size={14} aria-hidden />
            </Button>
          </div>
        }
      >
        {error && <p className="m-0 px-4 py-3 text-destructive text-sm" role="alert">{text[error]}</p>}
        {adding && (
          <AddHabitForm
            text={text}
            disabled={disabled}
            projects={projects.map((p) => ({ id: p.id, cwd: p.cwd, label: projectLabel(p) }))}
            onCancel={() => setAdding(false)}
            onSubmit={async (payload, report) => {
              const ok = await change({ action: 'add', ...payload }, report)
              if (ok) setAdding(false)
            }}
          />
        )}
        {!view && busy && <p role="status" className="m-0 p-4 text-muted-foreground text-sm">{text.loading}</p>}
        {view && <HabitLibrary view={view} text={text} disabled={disabled} change={change} />}
      </SettingsCard>
    </section>
  )
}

function CandidateRow({
  candidate,
  text,
  disabled,
  change
}: {
  candidate: MemoryCandidate
  text: MemoryText
  disabled: boolean
  change: Change
}): ReactElement {
  const { lang } = useI18n()
  const [showQuotes, setShowQuotes] = useState(false)
  const [editing, setEditing] = useState(false)
  const [draftText, setDraftText] = useState(candidate.text)
  const [draftCategory, setDraftCategory] = useState<MemoryCategory>(candidate.category)

  const firstQuote = candidate.evidence[0]?.quote
  const subline = candidate.reason === 'tainted_explicit'
    ? text.fromExternalTurn
    : singularizeOne(text.fromSessions.replace('{count}', String(candidate.sessionCount)))

  return (
    <div className="flex flex-col gap-2 px-4 py-3" data-testid="memory-candidate-item">
      {editing ? (
        <div className="flex flex-col gap-2 rounded-md border border-border bg-muted/30 p-3">
          <Textarea
            size="sm"
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            maxLength={200}
            rows={2}
            disabled={disabled}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="w-40">
              <SettingsSelect<MemoryCategory>
                label={text.addCategory}
                value={draftCategory}
                disabled={disabled}
                onChange={setDraftCategory}
                options={[
                  { value: 'workflow', label: text.groupWorkflow },
                  { value: 'profile', label: text.groupProfile },
                  { value: 'project', label: text.groupProject }
                ]}
              />
            </div>
            <div className="flex items-center gap-1.5">
              <Button size="sm" variant="outline" disabled={disabled} data-esc-cancel="" onClick={() => setEditing(false)}>{text.cancel}</Button>
              <Button
                size="sm"
                disabled={disabled || !draftText.trim()}
                onClick={() => {
                  void change({
                    action: 'candidate.accept',
                    id: candidate.id,
                    text: draftText.trim(),
                    category: draftCategory,
                    scope: draftCategory === 'project' ? 'project' : 'global'
                  }).then((ok) => { if (ok) setEditing(false) })
                }}
              >
                {text.accept}
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="font-medium text-foreground text-sm">{candidate.text}</div>
            {candidate.replaces?.text && (
              <p data-testid="memory-candidate-replaces" className="m-0 mt-1 break-words text-muted-foreground text-xs">{text.replacesOld}{candidate.replaces.text}</p>
            )}
            {firstQuote && !showQuotes && (
              <p className="m-0 mt-1 truncate text-muted-foreground text-xs" title={firstQuote}>“{firstQuote}”</p>
            )}
            <div className="mt-1 flex flex-wrap items-center gap-2 text-muted-foreground text-xs">
              <span>{subline}</span>
              {candidate.evidence.length > 0 && (
                <>
                  <span>·</span>
                  <button
                    type="button"
                    className="cursor-pointer text-foreground underline-offset-2 hover:underline"
                    onClick={() => setShowQuotes((prev) => !prev)}
                  >
                    {showQuotes ? text.hideQuotes : text.viewQuotes}
                  </button>
                </>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              size="sm"
              data-testid="memory-candidate-accept"
              disabled={disabled}
              onClick={() => void change({ action: 'candidate.accept', id: candidate.id })}
            >
              {text.accept}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => { setDraftText(candidate.text); setDraftCategory(candidate.category); setEditing(true) }}
            >
              {text.modify}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              data-testid="memory-candidate-dismiss"
              disabled={disabled}
              onClick={() => void change({ action: 'candidate.dismiss', id: candidate.id })}
            >
              {text.dismiss}
            </Button>
          </div>
        </div>
      )}
      {showQuotes && candidate.evidence.length > 0 && (
        <div className="mt-1 flex flex-col gap-1.5 rounded-md bg-muted/40 px-3 py-2 text-xs">
          {candidate.evidence.map((ev) => (
            <div key={`${ev.sessionId}:${ev.entryId}`} className="flex flex-col gap-0.5">
              <div className="flex items-center gap-2 text-muted-foreground">
                <span className="truncate text-foreground">{ev.sessionTitle || text.untitled}</span>
                {ev.at > 0 && <span>· {new Date(ev.at).toLocaleDateString(lang)}</span>}
                <Button
                  size="xs"
                  variant="ghost"
                  className="ms-auto"
                  onClick={() => void openSessionCitation(ev.sessionId, ev.entryId)}
                >
                  <ArrowUpRight size={12} aria-hidden />{text.goTo}
                </Button>
              </div>
              <blockquote className="m-0 border-border border-s-2 ps-2 text-foreground">“{ev.quote}”</blockquote>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function AddHabitForm({
  text,
  disabled,
  projects,
  onCancel,
  onSubmit
}: {
  text: MemoryText
  disabled: boolean
  projects: Array<{ id: string; cwd: string; label: string }>
  onCancel: () => void
  onSubmit: (
    payload: { text: string; category: MemoryCategory; scope: 'global' | 'project'; projectId?: string; projectCwd?: string },
    report: (error: keyof MemoryText) => void
  ) => Promise<void>
}): ReactElement {
  const [body, setBody] = useState('')
  const [category, setCategory] = useState<MemoryCategory>('workflow')
  const [projectId, setProjectId] = useState(projects[0]?.id ?? '')
  const [formError, setFormError] = useState<keyof MemoryText>()
  const trimmed = body.trim()
  const invalid = !trimmed || Array.from(trimmed).length > 200 || (category === 'project' && projects.length === 0)

  return (
    <div className="mx-4 my-3 flex flex-col gap-3 rounded-lg border border-border bg-muted/30 p-3" data-testid="memory-add-form">
      <Textarea
        size="sm"
        data-testid="memory-add-input"
        placeholder={text.addPlaceholder}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        maxLength={200}
        rows={2}
        disabled={disabled}
      />
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-40">
          <SettingsSelect<MemoryCategory>
            label={text.addCategory}
            testId="memory-add-category"
            value={category}
            disabled={disabled}
            onChange={setCategory}
            options={[
              { value: 'workflow', label: text.groupWorkflow },
              { value: 'profile', label: text.groupProfile },
              ...(projects.length > 0 ? [{ value: 'project' as const, label: text.groupProject }] : [])
            ]}
          />
        </div>
        {category === 'project' && projects.length > 0 && (
          <div className="w-48">
            <SettingsSelect<string>
              label={text.addProject}
              value={projectId}
              disabled={disabled}
              onChange={setProjectId}
              options={projects.map((p) => ({ value: p.id, label: p.label }))}
            />
          </div>
        )}
        <div className="ms-auto flex items-center gap-1.5">
          <Button size="sm" variant="outline" disabled={disabled} data-esc-cancel="" onClick={onCancel}>{text.cancel}</Button>
          <Button
            size="sm"
            data-testid="memory-add-submit"
            disabled={disabled || invalid}
            onClick={() => {
              const chosen = category === 'project' ? projects.find((p) => p.id === projectId) : undefined
              void onSubmit(
                {
                  text: trimmed,
                  category,
                  scope: category === 'project' ? 'project' : 'global',
                  ...(chosen ? { projectId: chosen.id, projectCwd: chosen.cwd } : {})
                },
                setFormError
              )
            }}
          >
            {text.save}
          </Button>
        </div>
      </div>
      {formError && <p className="m-0 text-destructive text-xs" role="alert">{text[formError]}</p>}
    </div>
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

function HabitLibrary({ view, text, disabled, change }: {
  view: ProjectMemoryView
  text: MemoryText
  disabled: boolean
  change: Change
}): ReactElement {
  const { lang } = useI18n()
  const sessions = useStore((s) => s.sessions)
  const names = useMemo(() => new Map(sessions.map((s) => [s.id, s.title])), [sessions])
  const projects = useStore((s) => s.settings?.projects)
  const aliases = useStore((s) => s.settings?.projectNames)
  const sourceName = (item: ProjectMemoryView['items'][number]): string => {
    const project = projectOf(item, projects)
    const cwd = project?.cwd ?? item.sourceCwd
    return project?.name || aliases?.[cwd] || shortProject(cwd) || text.independent
  }

  const [query, setQuery] = useState('')
  const [inspectId, setInspectId] = useState<string>()
  const [editId, setEditId] = useState<string>()
  const [confirmForgetId, setConfirmForgetId] = useState<string>()

  const needle = query.trim().toLowerCase()
  const filtered = view.items.filter((item) => !needle ||
    [item.text, item.title, item.sourceCwd, sourceName(item), names.get(item.sessionId)].some((v) => v?.toLowerCase().includes(needle)))

  const groups: Array<{ category: MemoryCategory; title: string; hint: string; items: ProjectMemoryView['items'] }> = [
    { category: 'workflow', title: text.groupWorkflow, hint: text.groupWorkflowHint, items: filtered.filter((i) => i.category === 'workflow') },
    { category: 'profile', title: text.groupProfile, hint: text.groupProfileHint, items: filtered.filter((i) => i.category === 'profile') },
    { category: 'project', title: text.groupProject, hint: text.groupProjectHint, items: filtered.filter((i) => i.category === 'project') }
  ]

  const provLabel = (prov: ProjectMemoryView['items'][number]['provenance']): string =>
    prov === 'organized' ? text.provOrganized : prov === 'manual' ? text.provManual : text.provExplicit

  return (
    <>
      {view.items.length === 0 ? (
        <div data-testid="memory-empty" className="flex flex-col items-center gap-1.5 px-6 py-8 text-center text-muted-foreground text-xs">
          <BookOpen size={20} aria-hidden />
          <span className="text-foreground text-sm">{text.emptyLine}</span>
        </div>
      ) : (
        <>
          {view.items.length > 5 && (
            <div className="px-4 py-3">
              <div className="relative" data-testid="memory-search">
                <Search className="pointer-events-none absolute start-2.5 top-1/2 z-10 -translate-y-1/2 text-muted-foreground" size={14} aria-hidden />
                <Input
                  type="search"
                  size="sm"
                  className="w-full *:ps-8"
                  aria-label={text.search}
                  placeholder={text.search}
                  value={query}
                  onValueChange={setQuery}
                />
              </div>
            </div>
          )}
          {filtered.length === 0 ? (
            <div className="flex flex-wrap items-center justify-center gap-2 p-6 text-muted-foreground text-sm">
              {text.noMatch}
              <Button size="sm" variant="ghost" onClick={() => setQuery('')}>{text.reset}</Button>
            </div>
          ) : (
            <div className="divide-y divide-border/50">
              {groups.filter((g) => g.items.length > 0).map((group) => (
                <div key={group.category} className="px-4 py-3" data-testid={`memory-group-${group.category}`}>
                  <div className="mb-2 flex items-center gap-1.5 text-muted-foreground text-xs">
                    <span className="font-medium text-foreground">{group.title}</span>
                    <span>· {group.hint}</span>
                  </div>
                  <div className="flex flex-col divide-y divide-border/40">
                    {group.items.map((item) => {
                      const isInspecting = inspectId === item.id
                      const isEditing = editId === item.id
                      const isConfirming = confirmForgetId === item.id
                      return (
                        <article key={item.id} data-testid="memory-item" data-category={item.category} className="min-w-0 py-2.5 first:pt-0 last:pb-0">
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="select-text break-words text-foreground text-sm">{item.text}</div>
                              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground text-xs">
                                <span>{provLabel(item.provenance)}</span>
                                {item.category === 'project' && <span>· {sourceName(item)}</span>}
                                {item.pinned && (
                                  <span className="inline-flex items-center gap-0.5 text-foreground">
                                    · <Lock size={12} aria-hidden />{text.locked}
                                  </span>
                                )}
                                {item.stale && <Badge size="sm" variant="outline">{text.staleTag}</Badge>}
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-2 text-muted-foreground text-xs">
                              <button
                                type="button"
                                className="cursor-pointer hover:text-foreground"
                                onClick={() => setInspectId(isInspecting ? undefined : item.id)}
                              >
                                {text.source}
                              </button>
                              <span>·</span>
                              <button
                                type="button"
                                className="cursor-pointer hover:text-foreground disabled:cursor-default disabled:opacity-50"
                                disabled={disabled}
                                data-testid="memory-edit"
                                onClick={() => { setEditId(isEditing ? undefined : item.id); setInspectId(undefined) }}
                              >
                                {text.edit}
                              </button>
                              <span>·</span>
                              <button
                                type="button"
                                className="cursor-pointer hover:text-foreground disabled:cursor-default disabled:opacity-50"
                                disabled={disabled}
                                data-testid="memory-lock"
                                title={text.lockHint}
                                onClick={() => void change({ action: 'edit', id: item.id, version: item.version, text: item.text, pinned: !item.pinned, category: item.category, scope: item.scope })}
                              >
                                {item.pinned ? text.unlock : text.lock}
                              </button>
                              <span>·</span>
                              <button
                                type="button"
                                className="cursor-pointer hover:text-destructive disabled:cursor-default disabled:opacity-50"
                                disabled={disabled}
                                data-testid="memory-forget"
                                onClick={() => setConfirmForgetId(isConfirming ? undefined : item.id)}
                              >
                                {text.forget}
                              </button>
                            </div>
                          </div>

                          {isConfirming && (
                            <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md bg-muted/40 px-3 py-2 text-xs">
                              <span className="me-auto text-muted-foreground">{text.forgetHint}</span>
                              <Button size="xs" variant="outline" disabled={disabled} data-esc-cancel="" onClick={() => setConfirmForgetId(undefined)}>{text.cancel}</Button>
                              <Button
                                size="xs"
                                variant="destructive-outline"
                                data-testid="memory-confirm"
                                disabled={disabled}
                                onClick={() => void change({ action: 'forget', id: item.id, version: item.version }).then((ok) => { if (ok) setConfirmForgetId(undefined) })}
                              >
                                {text.confirm}
                              </Button>
                            </div>
                          )}

                          {isInspecting && !isEditing && (
                            <MemoryDetails item={item} sourceCwd={item.sourceCwd} sessionTitle={names.get(item.sessionId)} text={text} disabled={disabled} />
                          )}

                          {isEditing && (
                            <MemoryEditor
                              item={item}
                              projectLabel={sourceName(item)}
                              text={text}
                              disabled={disabled}
                              onCancel={() => setEditId(undefined)}
                              onSave={async (fields, report) => {
                                const ok = await change({ action: 'edit', id: item.id, version: item.version, ...fields }, report)
                                if (ok) setEditId(undefined)
                              }}
                            />
                          )}
                        </article>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {/* 30 天内被替换或忘掉的可恢复历史 */}
      {view.archived.length > 0 && (
        <details className="group border-border/50 border-t px-4 py-3 text-xs" data-testid="memory-archived">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-muted-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRight size={13} className="shrink-0 transition-transform group-open:rotate-90" aria-hidden />
            <span>{text.archivedTitle}</span>
            <Badge size="sm" variant="secondary">{view.archived.length}</Badge>
          </summary>
          <div className="mt-2 flex flex-col gap-2">
            {view.archived.map((entry) => (
              <div key={entry.id} className="flex items-center justify-between gap-2 rounded-md bg-muted/30 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-foreground" title={entry.text}>{entry.text}</div>
                  <div className="text-[11px] text-muted-foreground">
                    {entry.reason === 'replaced' ? text.reasonReplaced : entry.reason === 'deleted_session' ? text.reasonDeletedSession : text.reasonForgotten}
                    {' · '}{new Date(entry.archivedAt).toLocaleDateString(lang)}
                  </div>
                </div>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => void change({ action: 'restore', archivedId: entry.id })}
                >
                  <RotateCcw size={12} aria-hidden />{text.restore}
                </Button>
              </div>
            ))}
          </div>
        </details>
      )}
    </>
  )
}
