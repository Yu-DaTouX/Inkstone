import { useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactElement } from 'react'
import type { ProjectRecord } from '../../../../../shared/ipc'
import { useI18n } from '../../../i18n'
import { useStore } from '../../../state/store'
import { Copy, FolderOpen, Trash2 } from '../../../ui/icons'
import { ProjectFavicon } from '../../../t3/components/ProjectFavicon'
import { normalizeIconText, PROJECT_ICON_COLORS, projectIconLook } from '../../../patterns/project-icon'
import { openAddProjectPalette, pickerOrder } from '../../projects'
import { useProjectSettingsTarget } from '../../projects/project-settings-target'
import { ProjectDirectoryDialog, setProjectArchived } from '../../sidebar/ProjectHeader'
import { ProjectDeleteDialog } from '../../sidebar/ProjectDeleteDialog'
import { shortProject } from '../../sidebar/sidebar-model'
import { Button, Input, SettingsCard, SettingsLine, SettingsSelect, SettingsSwitch } from '../coss/kit'
import { projectsText, type ProjectsText } from './projects-text'
import { ProjectMemorySettings } from './ProjectMemorySettings'

const AUTO = 'auto'

const labelOf = (project: ProjectRecord, names: Record<string, string> | undefined): string =>
  project.name || names?.[project.cwd] || shortProject(project.cwd)

async function patchProject(id: string, patch: Partial<ProjectRecord>, extra?: (projects: ProjectRecord[]) => Record<string, unknown>): Promise<boolean> {
  const state = useStore.getState()
  const projects = (state.settings?.projects ?? []).map((item) => {
    if (item.id !== id) return item
    const next: ProjectRecord = { ...item, ...patch, updatedAt: Date.now() }
    for (const key of ['iconColor', 'iconText', 'pinned'] as const) if (next[key] === undefined || next[key] === false || next[key] === '') delete next[key]
    return next
  })
  try {
    await state.patchSettings({ projects, ...extra?.(projects) })
    return true
  } catch {
    return false
  }
}

export function ProjectsSettings({ memory = false }: { memory?: boolean }): ReactElement {
  const pageId = memory ? 'v3-memory-settings' : 'v3-projects-settings'
  const { lang } = useI18n()
  const text = projectsText(lang)
  const projects = useStore((s) => s.settings?.projects)
  const names = useStore((s) => s.settings?.projectNames)
  const sessionCwd = useStore((s) => s.session?.cwd)
  const target = useProjectSettingsTarget((s) => s.projectId)
  const setTarget = useProjectSettingsTarget((s) => s.setProjectId)

  const ordered = useMemo(
    () => [...(projects ?? [])].sort((a, b) => Number(a.archived) - Number(b.archived) || pickerOrder(a, b)),
    [projects]
  )
  const fallback = ordered.find((item) => !item.archived && sessionCwd && item.cwd.toLowerCase() === sessionCwd.toLowerCase()) ?? ordered[0]
  const project = ordered.find((item) => item.id === target) ?? fallback

  useEffect(() => {
    if (project && project.id !== target) setTarget(project.id)
  }, [project, target, setTarget])

  if (!project) {
    return (
      <section className="flex min-w-0 flex-col gap-6" data-testid={pageId}>
        <SettingsCard>
          <SettingsLine
            label={text.empty}
            control={<Button variant="outline" size="sm" onClick={() => openAddProjectPalette()} data-testid="v3-projects-add">{text.addProject}</Button>}
          />
        </SettingsCard>
      </section>
    )
  }

  const picker = (
    <SettingsLine
      label={text.scope}
      description={memory ? <span className="block truncate" title={project.cwd}>{project.cwd}</span> : undefined}
      fill
      control={(
        <SettingsSelect
          label={text.pickProject}
          value={project.id}
          testId={memory ? 'memory-project-picker' : 'v3-projects-picker'}
          options={ordered.map(item => ({ value: item.id, label: `${labelOf(item, names)}${item.archived ? text.archivedTag : ''}`, testId: `project-option-${item.id}` }))}
          onChange={setTarget}
        />
      )}
    />
  )
  return (
    <section className="flex min-w-0 flex-col gap-6" data-testid={pageId}>
      {memory ? <ProjectMemorySettings key={project.id} project={project} picker={picker} /> : <>
        <SettingsCard>{picker}</SettingsCard>
        <ProjectDetail key={project.id} project={project} label={labelOf(project, names)} text={text} />
      </>}
    </section>
  )
}

function ProjectDetail({ project, label, text }: { project: ProjectRecord; label: string; text: ProjectsText }): ReactElement {
  const projects = useStore((s) => s.settings?.projects)
  const notify = useStore((s) => s.notify)
  const [name, setName] = useState(label)
  const [iconText, setIconText] = useState(project.iconText ?? '')
  const [dialog, setDialog] = useState<'directory' | 'delete' | null>(null)
  const [busy, setBusy] = useState(false)
  const editing = useRef(false)
  const autoLook = projectIconLook((projects ?? []).map((item) => item.id === project.id ? { ...item, iconColor: undefined, iconText: undefined } : item), project.id, label)

  useEffect(() => {
    if (!editing.current) setName(label)
  }, [label])
  useEffect(() => setIconText(project.iconText ?? ''), [project.iconText])

  const fail = (): void => notify('error', text.saveFailed)

  const saveName = async (): Promise<void> => {
    editing.current = false
    const next = name.trim()
    if (!next) {
      setName(label)
      notify('error', text.nameEmpty)
      return
    }
    if (next === label) return
    const ok = await patchProject(project.id, { name: next }, () => ({ projectNames: { ...useStore.getState().settings?.projectNames, [project.cwd]: next } }))
    if (!ok) fail()
  }

  const saveIconText = async (): Promise<void> => {
    const next = normalizeIconText(iconText)
    if (next === (project.iconText ?? '')) return
    if (!(await patchProject(project.id, { iconText: next || undefined }))) fail()
  }

  const run = async (action: () => Promise<boolean>, failed = text.saveFailed): Promise<void> => {
    setBusy(true)
    const ok = await action()
    setBusy(false)
    if (!ok) notify('error', failed)
  }

  const blurOnEnter = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur()
  }

  return (
    <>
      <SettingsCard title={text.name} testId="v3-projects-overview">
        <SettingsLine
          label={text.name}
          settingId="projects-name"
          fill
          control={(
            <Input
              size="sm"
              aria-label={text.name}
              value={name}
              onChange={(event: ChangeEvent<HTMLInputElement>) => { editing.current = true; setName(event.target.value) }}
              onBlur={() => void saveName()}
              onKeyDown={blurOnEnter}
              data-testid="v3-projects-name"
            />
          )}
        />
        <SettingsLine
          label={text.icon}
          settingId="projects-icon"
          fill
          control={(
            <div className="flex items-center gap-2">
              <ProjectFavicon project={{ projectId: project.id, displayName: label }} className="t3-favicon--lg" />
              <div className="min-w-0 flex-1">
                <SettingsSelect
                  label={text.iconColor}
                  value={project.iconColor ? String(project.iconColor) : AUTO}
                  testId="v3-projects-icon-color"
                  options={[
                    { value: AUTO, label: text.iconAuto, icon: <Swatch tone={autoLook.tone} /> },
                    ...PROJECT_ICON_COLORS.map((tone) => ({ value: String(tone), label: `${text.iconColor} ${tone}`, icon: <Swatch tone={tone} /> }))
                  ]}
                  onChange={(key) => {
                    const tone = key === AUTO ? undefined : Number(key)
                    void run(() => patchProject(project.id, { iconColor: tone }))
                  }}
                />
              </div>
              <Input
                size="sm"
                className="w-14 shrink-0"
                aria-label={text.iconText}
                placeholder={autoLook.text}
                value={iconText}
                onChange={(event: ChangeEvent<HTMLInputElement>) => setIconText(normalizeIconText(event.target.value))}
                onBlur={() => void saveIconText()}
                onKeyDown={blurOnEnter}
                data-testid="v3-projects-icon-text"
              />
            </div>
          )}
        />
        <SettingsLine
          label={text.folder}
          description={(
            <a
              href={project.cwd}
              className="inline-flex max-w-full items-center gap-1 font-mono text-foreground underline-offset-2 hover:underline"
              title={text.reveal}
              data-testid="v3-projects-folder-reveal"
              onClick={(event) => {
                event.preventDefault()
                void window.yan.revealPath(project.cwd).catch((cause) => notify('error', String(cause)))
              }}
            >
              <span className="truncate">{project.cwd}</span>
              <FolderOpen className="size-3 shrink-0" aria-hidden="true" />
            </a>
          )}
          settingId="projects-folder"
          control={(
            <>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={text.copyPath}
                title={text.copyPath}
                data-testid="v3-projects-folder-copy"
                onClick={() => void navigator.clipboard.writeText(project.cwd).then(() => notify('info', text.copied), (cause) => notify('error', String(cause)))}
              >
                <Copy className="size-3.5" aria-hidden="true" />
              </Button>
              <Button variant="outline" size="sm" onClick={() => setDialog('directory')} data-testid="v3-projects-folder-change">{text.folderChange}</Button>
            </>
          )}
        />
        <SettingsLine
          label={text.pin}
          description={text.pinDesc}
          settingId="projects-pin"
          control={<SettingsSwitch label={text.pin} checked={project.pinned === true} disabled={busy} testId="v3-projects-pin" onChange={(on) => void run(() => patchProject(project.id, { pinned: on }))} />}
        />
        <SettingsLine
          label={text.archive}
          description={project.archived ? text.archivedDesc : text.archiveDesc}
          settingId="projects-archive"
          control={(
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void run(() => setProjectArchived(project.id, !project.archived), text.archiveFailed)} data-testid="v3-projects-archive">
              {project.archived ? text.unarchive : text.archive}
            </Button>
          )}
        />
      </SettingsCard>
      <SettingsCard>
        <SettingsLine label={text.memory} control={
          <Button variant="outline" size="sm" data-testid="project-open-memory" onClick={() => useStore.getState().openSettings('memory')}>{text.manageMemory}</Button>
        } />
      </SettingsCard>
      <SettingsCard title={text.danger}>
        <SettingsLine
          label={text.remove}
          description={text.removeDesc}
          settingId="projects-remove"
          control={(
            <Button variant="destructive-outline" size="sm" onClick={() => setDialog('delete')} data-testid="v3-projects-remove">
              <Trash2 size={14} aria-hidden="true" />
              {text.removeAction}
            </Button>
          )}
        />
      </SettingsCard>
      {dialog === 'directory' ? <ProjectDirectoryDialog project={project} onClose={() => setDialog(null)} /> : null}
      {dialog === 'delete' ? <ProjectDeleteDialog project={project} name={label} onClose={() => setDialog(null)} /> : null}
    </>
  )
}

function Swatch({ tone }: { tone: number }): ReactElement {
  return <span aria-hidden className="size-3 shrink-0 rounded-sm" style={{ backgroundColor: `var(--data-${tone})` }} />
}
