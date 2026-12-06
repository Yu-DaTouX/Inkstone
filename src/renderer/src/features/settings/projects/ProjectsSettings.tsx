import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type { ProjectRecord } from '../../../../../shared/ipc'
import { useI18n } from '../../../i18n'
import { useStore } from '../../../state/store'
import { Button, ListBoxItem, Select, Switch } from '../../../ui'
import { Copy, FolderOpen, Trash2 } from '../../../ui/icons'
import { ProjectFavicon } from '../../../t3/components/ProjectFavicon'
import { normalizeIconText, PROJECT_ICON_COLORS, projectIconLook } from '../../../patterns/project-icon'
import { openAddProjectPalette, pickerOrder } from '../../projects'
import { useProjectSettingsTarget } from '../../projects/project-settings-target'
import { ProjectDirectoryDialog, setProjectArchived } from '../../sidebar/ProjectHeader'
import { ProjectDeleteDialog } from '../../sidebar/ProjectDeleteDialog'
import { shortProject } from '../../sidebar/sidebar-model'
import { SettingsGroup, SettingsRow } from '../root/controls'
import { projectsText, type ProjectsText } from './projects-text'
import './projects-settings.css'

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

export function ProjectsSettings(): ReactElement {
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
      <section className="settings-section" data-testid="v3-projects-settings">
        <SettingsGroup>
          <SettingsRow label={text.empty}>
            <Button variant="secondary" onPress={() => openAddProjectPalette()} data-testid="v3-projects-add">{text.addProject}</Button>
          </SettingsRow>
        </SettingsGroup>
      </section>
    )
  }

  return (
    <section className="settings-section" data-testid="v3-projects-settings">
      <div className="proj-scope">
        <span>{text.scope}</span>
        <Select
          size="sm"
          aria-label={text.pickProject}
          className="proj-scope__select"
          selectedKey={project.id}
          onSelectionChange={(key) => { if (key != null) setTarget(String(key)) }}
          data-testid="v3-projects-picker"
        >
          {ordered.map((item) => (
            <ListBoxItem key={item.id} id={item.id} textValue={labelOf(item, names)}>
              {labelOf(item, names)}{item.archived ? text.archivedTag : ''}
            </ListBoxItem>
          ))}
        </Select>
      </div>
      <ProjectDetail key={project.id} project={project} label={labelOf(project, names)} text={text} />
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

  return (
    <>
      <SettingsGroup label={text.name} testId="v3-projects-overview">
        <SettingsRow label={text.name} description={text.nameDesc} settingId="projects-name">
          <input
            className="ui-input proj-input"
            aria-label={text.name}
            value={name}
            onChange={(event) => { editing.current = true; setName(event.target.value) }}
            onBlur={() => void saveName()}
            onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur() }}
            data-testid="v3-projects-name"
          />
        </SettingsRow>
        <SettingsRow label={text.icon} description={project.iconColor || project.iconText ? `${project.iconText || autoLook.text} · ${project.iconColor ? `${text.iconColor} ${project.iconColor}` : text.iconAuto}` : text.iconAuto} settingId="projects-icon">
          <div className="proj-icon">
            <ProjectFavicon project={{ projectId: project.id, displayName: label }} className="t3-favicon--lg" />
            <Select
              size="sm"
              aria-label={text.iconColor}
              className="proj-icon__color"
              selectedKey={project.iconColor ? String(project.iconColor) : AUTO}
              onSelectionChange={(key) => {
                const tone = key == null || key === AUTO ? undefined : Number(key)
                void run(() => patchProject(project.id, { iconColor: tone }))
              }}
              data-testid="v3-projects-icon-color"
            >
              <ListBoxItem id={AUTO} textValue={text.iconAuto}>
                <span className="proj-swatch-row"><Swatch tone={autoLook.tone} />{text.iconAuto}</span>
              </ListBoxItem>
              {PROJECT_ICON_COLORS.map((tone) => (
                <ListBoxItem key={tone} id={String(tone)} textValue={`${text.iconColor} ${tone}`}>
                  <span className="proj-swatch-row"><Swatch tone={tone} />{`${text.iconColor} ${tone}`}</span>
                </ListBoxItem>
              ))}
            </Select>
            <input
              className="ui-input proj-icon__text"
              aria-label={text.iconText}
              title={text.iconTextDesc}
              placeholder={autoLook.text}
              value={iconText}
              onChange={(event) => setIconText(normalizeIconText(event.target.value))}
              onBlur={() => void saveIconText()}
              onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur() }}
              data-testid="v3-projects-icon-text"
            />
          </div>
        </SettingsRow>
        <SettingsRow label={text.folder} description={<span className="settings-path" title={project.cwd}>{project.cwd}</span>} settingId="projects-folder">
          <Button variant="secondary" size="sm" icon={<FolderOpen size={14} />} aria-label={text.reveal} tooltip={text.reveal} onPress={() => void window.yan.revealPath(project.cwd).catch((cause) => notify('error', String(cause)))} />
          <Button variant="secondary" size="sm" icon={<Copy size={14} />} aria-label={text.copyPath} tooltip={text.copyPath} onPress={() => void navigator.clipboard.writeText(project.cwd).then(() => notify('info', text.copied), (cause) => notify('error', String(cause)))} />
          <Button variant="secondary" size="sm" onPress={() => setDialog('directory')} data-testid="v3-projects-folder-change">{text.folderChange}</Button>
        </SettingsRow>
        <SettingsRow label={text.pin} description={text.pinDesc} settingId="projects-pin">
          <Switch
            aria-label={text.pin}
            isSelected={project.pinned === true}
            isDisabled={busy}
            onChange={(on) => void run(() => patchProject(project.id, { pinned: on }))}
            data-testid="v3-projects-pin"
          />
        </SettingsRow>
        <SettingsRow label={text.archive} description={project.archived ? text.archivedDesc : text.archiveDesc} settingId="projects-archive">
          <Button variant="secondary" size="sm" isDisabled={busy} onPress={() => void run(() => setProjectArchived(project.id, !project.archived), text.archiveFailed)} data-testid="v3-projects-archive">
            {project.archived ? text.unarchive : text.archive}
          </Button>
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title={text.danger}>
        <SettingsRow label={text.remove} description={text.removeDesc} settingId="projects-remove">
          <Button variant="danger" size="sm" icon={<Trash2 size={14} />} onPress={() => setDialog('delete')} data-testid="v3-projects-remove">{text.removeAction}</Button>
        </SettingsRow>
      </SettingsGroup>
      {dialog === 'directory' ? <ProjectDirectoryDialog project={project} onClose={() => setDialog(null)} /> : null}
      {dialog === 'delete' ? <ProjectDeleteDialog project={project} name={label} onClose={() => setDialog(null)} /> : null}
    </>
  )
}

function Swatch({ tone }: { tone: number }): ReactElement {
  return <span aria-hidden className="proj-swatch" style={{ backgroundColor: `var(--data-${tone})` }} />
}
