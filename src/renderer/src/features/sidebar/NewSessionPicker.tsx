import { CircleDashed, FolderPlus, Search } from '../../ui/icons'
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from 'react'
import type { ProjectRecord } from '../../../../shared/ipc'
import { useT } from '../../i18n'
import { useStore } from '../../state/store'
import {
  CommandSurface,
  CommandSurfaceBody,
  CommandSurfaceFooter,
  CommandSurfaceHeader,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  isImeComposing,
  Kbd,
  KbdGroup,
  ListRow,
  usePresence
} from '../../ui'
import { ProjectFavicon } from '../../t3/components/ProjectFavicon'
import { openAddProjectPalette, pickerOrder } from '../projects'
import { shortProject } from './sidebar-model'
import './new-session-palette.css'

const SHORTCUT_SLOTS = 9
const MOD_KEY = /Mac/i.test(navigator.platform) ? '⌘' : 'Ctrl'

type PickerOption =
  | { kind: 'project'; project: ProjectRecord; label: string; current: boolean; slot: number }
  | { kind: 'global' }
  | { kind: 'add' }

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  onProject: (project: ProjectRecord) => void
  /** Shows a "No project" row that starts a session in the default work folder. */
  onNoProject?: () => void
}

const samePath = (a: string | undefined, b: string): boolean => !!a && a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase()

export function NewSessionPicker({ open, onOpenChange, ...rest }: Props): ReactElement | null {
  const presence = usePresence(open, { exit: '3' })
  return presence.present ? <PickerBody open={open} onOpenChange={onOpenChange} {...rest} /> : null
}

function PickerBody({ open, onOpenChange, onProject, onNoProject }: Props): ReactElement {
  const t = useT()
  const projects = useStore((s) => s.settings?.projects)
  const projectNames = useStore((s) => s.settings?.projectNames)
  const sessionCwd = useStore((s) => s.session?.cwd)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  const close = (): void => onOpenChange(false)

  const options = useMemo<PickerOption[]>(() => {
    const needle = query.trim().toLowerCase()
    const listed = (projects ?? [])
      .filter((project) => !project.archived)
      .map((project) => ({ project, label: project.name || projectNames?.[project.cwd] || shortProject(project.cwd), current: samePath(sessionCwd, project.cwd) }))
      .sort((a, b) => Number(b.current) - Number(a.current) || pickerOrder(a.project, b.project))
      .filter((entry) => !needle || entry.label.toLowerCase().includes(needle) || entry.project.cwd.toLowerCase().includes(needle))
      .map((entry, index) => ({ kind: 'project' as const, ...entry, slot: index + 1 }))
    const global = onNoProject && (!needle || t('sidebar.t3.newPicker.noProject').toLowerCase().includes(needle)) ? [{ kind: 'global' as const }] : []
    const lead = listed[0]?.current ? 1 : 0
    return [...listed.slice(0, lead), ...global, ...listed.slice(lead), { kind: 'add' }]
  }, [projects, projectNames, sessionCwd, query, onNoProject, t])

  const firstAction = options.findIndex((option) => option.kind === 'add')
  const projectCount = options.filter((option) => option.kind === 'project').length
  const safeActive = Math.min(active, options.length - 1)

  useEffect(() => setActive(0), [query])
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${safeActive}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [safeActive])

  const run = (option: PickerOption | undefined): void => {
    if (!option || !open) return
    close()
    if (option.kind === 'project') onProject(option.project)
    else if (option.kind === 'global') onNoProject?.()
    else openAddProjectPalette()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    const slot = /^[1-9]$/.test(event.key) && (event.ctrlKey || event.metaKey) ? Number(event.key) : 0
    if (slot) {
      event.preventDefault()
      run(options.find((option) => option.kind === 'project' && option.slot === slot))
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((safeActive + step + options.length) % options.length)
    } else if (event.key === 'Enter') {
      if (isImeComposing(event)) return
      event.preventDefault()
      run(options[safeActive])
    }
  }

  const row = (option: PickerOption, index: number): ReactNode => {
    const selected = index === safeActive
    const common = {
      id: `nsc-opt-${index}`,
      role: 'option',
      tabIndex: -1,
      'aria-selected': selected,
      'data-index': index,
      'data-active': selected ? 'true' : undefined,
      hoverHighlight: false,
      className: 'nsc-option',
      onMouseDown: (event: { preventDefault: () => void }) => event.preventDefault(),
      onMouseMove: () => { if (index !== safeActive) setActive(index) },
      onClick: () => run(option)
    } as const
    if (option.kind === 'project') {
      const path = <span title={option.project.cwd}>{option.project.cwd}</span>
      return (
        <ListRow
          key={option.project.id}
          {...common}
          icon={<ProjectFavicon project={{ projectId: option.project.id, displayName: option.label }} className="t3-favicon--lg" />}
          description={option.current ? <>{t('sidebar.t3.newPicker.current')} · {path}</> : path}
          trailing={option.slot <= SHORTCUT_SLOTS ? <KbdGroup keys={[MOD_KEY, String(option.slot)]} /> : undefined}
          data-testid="v3-new-session-project"
          data-current={option.current ? 'true' : undefined}
        >
          {option.label}
        </ListRow>
      )
    }
    if (option.kind === 'global') {
      return (
        <ListRow key="global" {...common} icon={<CircleDashed size={16} />} description={t('sidebar.t3.newPicker.noProjectDesc')} data-testid="v3-new-session-global">
          {t('sidebar.t3.newPicker.noProject')}
        </ListRow>
      )
    }
    return (
      <ListRow key="add" {...common} icon={<FolderPlus size={16} />} description={t('sidebar.t3.newPicker.addProjectDesc')} data-testid="v3-new-session-add">
        {t('sidebar.t3.newPicker.addProject')}
      </ListRow>
    )
  }

  return (
    <CommandSurface isOpen={open} onOpenChange={onOpenChange} aria-label={t('sidebar.t3.newPicker.label')} className="nsc-surface" data-testid="v3-new-session-picker">
      <CommandSurfaceHeader>
        <InputGroup>
          <InputGroupAddon align="start">
            <Search size={16} aria-hidden="true" />
          </InputGroupAddon>
          <InputGroupInput
            autoFocus
            type="text"
            role="combobox"
            aria-label={t('sidebar.t3.newPicker.search')}
            aria-expanded="true"
            aria-controls="nsc-list"
            aria-autocomplete="list"
            aria-activedescendant={`nsc-opt-${safeActive}`}
            placeholder={t('sidebar.t3.newPicker.search')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            autoComplete="off"
            spellCheck={false}
            data-testid="v3-new-session-search"
          />
        </InputGroup>
      </CommandSurfaceHeader>
      <CommandSurfaceBody>
        <div ref={listRef} id="nsc-list" className="nsc-list" role="listbox" aria-label={t('sidebar.t3.newPicker.label')}>
          {options.map((option, index) => (
            <Fragment key={option.kind === 'project' ? option.project.id : option.kind}>
              {index === 0 ? <div className="nsc-group" aria-hidden="true">{t('sidebar.t3.newPicker.title')}</div> : null}
              {index === 0 && projectCount === 0 ? <div className="nsc-empty">{t('sidebar.t3.newPicker.empty')}</div> : null}
              {index === firstAction ? <div className="nsc-split" aria-hidden="true" /> : null}
              {row(option, index)}
            </Fragment>
          ))}
        </div>
      </CommandSurfaceBody>
      <CommandSurfaceFooter aria-hidden="true" className="nsc-foot">
        <span className="nsc-foot__item">
          <Kbd>↑↓</Kbd>
          {t('project.add.key.select')}
        </span>
        <span className="nsc-foot__item">
          <Kbd>Enter</Kbd>
          {t('project.add.key.confirm')}
        </span>
        <span className="nsc-foot__item">
          <Kbd>Esc</Kbd>
          {t('project.add.key.close')}
        </span>
      </CommandSurfaceFooter>
    </CommandSurface>
  )
}
