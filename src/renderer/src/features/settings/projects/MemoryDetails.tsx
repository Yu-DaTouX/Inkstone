import { useEffect, useRef, useState, type ReactElement } from 'react'
import type { MemoryCategory, MemoryEvidenceQuote, MemoryItem, MemoryOrigin, ProjectMemoryAction, ProjectMemoryView } from '../../../../../shared/project-memory'
import { openSessionCitation } from '../../session/open-session'
import { shortProject } from '../../sidebar/sidebar-model'
import { useI18n } from '../../../i18n'
import { useStore } from '../../../state/store'
import { ArrowUpRight } from '../../../ui/icons'
import { Checkbox } from '../../../ui/Checkbox'
import { Textarea } from '../../../ui-coss/textarea'
import { Button, SettingsSelect } from '../coss/kit'
import { KEEP_PROJECT, projectChoices } from './memory-project'
import type { MemoryText } from './memory-text'

interface ItemProps {
  item: MemoryItem & { category: MemoryCategory }
  text: MemoryText
  disabled: boolean
}

export function MemoryDetails({ item, text, sourceCwd, sessionTitle }: ItemProps & {
  sourceCwd: string
  sessionTitle?: string
}): ReactElement {
  const { lang } = useI18n()
  const [quotes, setQuotes] = useState<MemoryEvidenceQuote[]>([])
  const [legacyQuotes, setLegacyQuotes] = useState<string[]>([])
  const [origin, setOrigin] = useState<MemoryOrigin | null>()
  const [gone, setGone] = useState(false)
  const { id, version } = item

  useEffect(() => {
    let cancelled = false
    void window.yan.projectMemory({ action: 'inspect', id, version }).then(
      (result) => {
        if (cancelled) return
        setQuotes(result.evidenceQuotes ?? [])
        setLegacyQuotes(result.statements ?? [])
        setGone(!!result.sourceMissing)
        setOrigin(result.origin ?? (result.sourceMissing ? undefined : null))
      },
      () => { if (!cancelled) setOrigin(null) }
    )
    return () => { cancelled = true }
  }, [id, version])

  const title = sessionTitle || origin?.sessionTitle
  const fallbackQuotes = quotes.length ? [] : [...legacyQuotes, ...(origin?.excerpt && !legacyQuotes.includes(origin.excerpt) ? [origin.excerpt] : [])]

  return (
    <div className="mt-2 flex min-w-0 flex-col gap-2 rounded-md bg-muted/40 px-3 py-2 text-xs" data-testid="memory-details">
      {quotes.length > 0 ? (
        <div className="flex flex-col gap-2">
          {quotes.map((ev) => (
            <div key={`${ev.sessionId}:${ev.entryId}`} className="flex flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                <span className="min-w-0 truncate text-foreground">{ev.sessionTitle || title || text.untitled}</span>
                {ev.at > 0 && <span>· {new Date(ev.at).toLocaleDateString(lang)}</span>}
                <Button size="xs" variant="ghost" className="ms-auto" data-testid="memory-origin"
                  onClick={() => void openSessionCitation(ev.sessionId, ev.entryId)}>
                  <ArrowUpRight size={12} aria-hidden />{text.goTo}
                </Button>
              </div>
              <blockquote className="m-0 select-text whitespace-pre-wrap break-words border-border border-s-2 ps-2 text-foreground">
                “{ev.quote}”
              </blockquote>
            </div>
          ))}
        </div>
      ) : (
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
            <span className="min-w-0 truncate" title={`${sourceCwd} · ${item.sessionId}${origin?.entryId ? ` · ${origin.entryId}` : ''}`}>
              {text.source} · <span className="text-foreground">{title || text.untitled}</span>
            </span>
            {origin && item.sessionId && !item.sessionId.startsWith('manual-') && (
              <Button size="xs" variant="ghost" className="ms-auto" data-testid="memory-origin"
                onClick={() => void openSessionCitation(item.sessionId, origin.entryId)}>
                <ArrowUpRight size={12} aria-hidden />{origin.entryId ? text.goTo : text.openChat}
              </Button>
            )}
          </div>
          {fallbackQuotes.map((quote, index) => (
            <blockquote key={index} className="m-0 select-text whitespace-pre-wrap break-words border-border border-s-2 ps-2 text-foreground">
              “{quote}”
            </blockquote>
          ))}
          {origin && !origin.entryId && <span className="text-muted-foreground">{text.missingTurn}</span>}
        </>
      )}
      {gone && <span data-testid="memory-source-gone" className="text-muted-foreground">{text.sourceGone}</span>}
      {origin === null && !quotes.length && <span role="alert" className="text-destructive">{text.evidenceError}</span>}
    </div>
  )
}

export function MemoryEditor({ item, projectLabel, text, disabled, onCancel, onSave }: Omit<ItemProps, 'item'> & {
  item: ProjectMemoryView['items'][number]
  projectLabel: string
  onCancel: () => void
  onSave: (
    fields: Pick<Extract<ProjectMemoryAction, { action: 'edit' }>, 'text' | 'pinned' | 'category' | 'scope' | 'projectId' | 'projectCwd'>,
    report: (error: keyof MemoryText) => void
  ) => Promise<void>
}): ReactElement {
  const editor = useRef<HTMLDivElement>(null)
  const projects = useStore((s) => s.settings?.projects ?? []).filter((p) => !p.archived)
  const aliases = useStore((s) => s.settings?.projectNames)
  const [error, setError] = useState<keyof MemoryText>()
  useEffect(() => { editor.current?.scrollIntoView({ block: 'nearest' }) }, [])

  const [body, setBody] = useState(item.text)
  const [category, setCategory] = useState<MemoryCategory>(item.category)
  const { initial, others } = projectChoices(item, projects)
  const [projectId, setProjectId] = useState(initial)
  const [locked, setLocked] = useState(item.pinned)

  const max = item.text.length > 200 ? Math.min(2000, item.text.length + 200) : 200
  const trimmed = body.trim()
  const canUseProject = projects.length > 0 || item.category === 'project' || Boolean(item.sourceProjectId) || Boolean(item.sourceCwd.trim())
  const invalid = !trimmed || Array.from(trimmed).length > max || (category === 'project' && !canUseProject)

  return (
    <div ref={editor} data-testid="memory-editor" className="mt-2 flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-muted/30 p-3 text-foreground text-sm">
      <label className="flex flex-col gap-1.5 text-muted-foreground text-xs">
        <span className="flex justify-between">{text.content}<span className="tabular-nums">{Array.from(body).length}/{max}</span></span>
        <Textarea size="sm" data-testid="memory-body" value={body} onChange={(e) => setBody(e.target.value)} rows={2} maxLength={max} disabled={disabled} />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-40">
          <SettingsSelect<MemoryCategory>
            label={text.addCategory}
            testId="memory-edit-category"
            value={category}
            disabled={disabled}
            onChange={setCategory}
            options={[
              { value: 'workflow', label: text.groupWorkflow },
              { value: 'profile', label: text.groupProfile },
              ...(canUseProject ? [{ value: 'project' as const, label: text.groupProject }] : [])
            ]}
          />
        </div>
        {category === 'project' && projects.length > 0 && (
          <div className="w-48">
            <SettingsSelect<string>
              label={text.addProject}
              testId="memory-edit-project"
              value={projectId}
              disabled={disabled}
              onChange={setProjectId}
              options={[
                ...(item.category === 'project' ? [{ value: KEEP_PROJECT, label: projectLabel }] : []),
                ...others.map((p) => ({ value: p.id, label: p.name || aliases?.[p.cwd] || shortProject(p.cwd) || p.cwd }))
              ]}
            />
          </div>
        )}
      </div>
      <Checkbox isSelected={locked} isDisabled={disabled} onChange={setLocked}>
        <span className="text-xs">{text.lock} · {text.lockHint}</span>
      </Checkbox>
      {error && <p className="m-0 text-destructive text-xs" role="alert">{text[error]}</p>}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="outline" disabled={disabled} data-esc-cancel="" onClick={onCancel}>{text.cancel}</Button>
        <Button
          size="sm"
          data-testid="memory-save"
          disabled={disabled || invalid}
          onClick={() => {
            const chosenProject = category === 'project' ? projects.find((p) => p.id === projectId) : undefined
            void onSave(
              {
                text: trimmed,
                pinned: locked,
                category,
                scope: category === 'project' ? 'project' : 'global',
                ...(chosenProject ? { projectId: chosenProject.id, projectCwd: chosenProject.cwd } : {})
              },
              setError
            )
          }}
        >
          {text.save}
        </Button>
      </div>
    </div>
  )
}
