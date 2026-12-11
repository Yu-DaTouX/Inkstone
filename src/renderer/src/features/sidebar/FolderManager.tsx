import { Check, ChevronRight, FolderCog, FolderMinus, FolderPlus, Layers, Pin, Search, Settings } from '../../ui/icons'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactElement } from 'react'
import { useT } from '../../i18n'
import { InputGroup, InputGroupAddon, InputGroupInput, isImeComposing, ListRow } from '../../ui'
import { Popover, PopoverPopup, useAnchoredPopover } from '../../ui-coss/popover'
import { ProjectFavicon } from '../../t3/components/ProjectFavicon'
import { SidebarHeaderIconButton } from '../../t3/components/sidebar/SidebarThreadHeader'
import { NO_PROJECT_ID } from '../../t3/adapters/sidebar/types'
import type { SidebarProjectView } from '../../t3/adapters/sidebar/types'
import { useI18n } from '../../i18n'
import { useStore } from '../../state/store'
import { pickerOrder } from '../projects/project-order'
import { openProjectSettings } from '../projects/project-settings-target'
import { setProjectPinned } from './ProjectMenu'
import { sidebarText } from './sidebar-text'
import './new-session-picker.css'

type FilterOption =
  | { kind: 'all' }
  | { kind: 'project'; project: SidebarProjectView }
  | { kind: 'none' }
  | { kind: 'archived-toggle'; count: number }
  | { kind: 'archived'; project: SidebarProjectView }
  | { kind: 'add' }

const ACTIONS: FilterOption[] = [{ kind: 'add' }]

interface Props {
  value: string | null
  projects: readonly SidebarProjectView[]
  onChange: (value: string | null) => void
  onAdd: () => void
  counts: ReadonlyMap<string, number>
}

export function FolderManager({ value, projects, onChange, onAdd, counts }: Props): ReactElement {
  const t = useT()
  const picker = useAnchoredPopover<HTMLElement>()
  const setOpen = picker.setOpen
  const current = value && value !== NO_PROJECT_ID ? projects.find((project) => project.projectId === value) : undefined
  const label = value === null
    ? t('sidebar.t3.filter.label')
    : t('sidebar.t3.filter.active', { name: value === NO_PROJECT_ID ? t('sidebar.t3.filter.none') : (current?.displayName ?? '') })
  return (
    <>
      <SidebarHeaderIconButton
        label={label}
        data-active={value !== null ? 'true' : undefined}
        aria-haspopup="dialog"
        aria-expanded={picker.open}
        data-testid="v3-project-filter"
        onPress={(event) => {
          picker.anchorRef.current = event.target as HTMLElement
          picker.toggle()
        }}
      >
        {current ? (
          <ProjectFavicon project={{ projectId: current.projectId, displayName: current.displayName }} />
        ) : value === NO_PROJECT_ID ? (
          <FolderMinus />
        ) : (
          <FolderCog />
        )}
      </SidebarHeaderIconButton>
      <Popover open={picker.open} onOpenChange={picker.onOpenChange}>
        <PopoverPopup anchor={picker.anchorRef} align="start" sideOffset={6} padding="compact" className="new-session-picker" aria-label={t('sidebar.t3.filter.label')} testId="v3-project-filter-panel">
          <FilterBody
            value={value}
            projects={projects}
            onPick={(next) => {
              setOpen(false)
              onChange(next)
            }}
            onSettings={(projectId) => {
              setOpen(false)
              openProjectSettings(projectId)
            }}
            counts={counts}
            onAdd={() => {
              setOpen(false)
              onAdd()
            }}
          />
        </PopoverPopup>
      </Popover>
    </>
  )
}

function FilterBody({ value, projects, onPick, onSettings, onAdd, counts }: {
  value: string | null
  projects: readonly SidebarProjectView[]
  onPick: (value: string | null) => void
  onSettings: (projectId: string) => void
  onAdd: () => void
  counts: ReadonlyMap<string, number>
}): ReactElement {
  const t = useT()
  const { lang } = useI18n()
  const own = sidebarText(lang)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [archivedOpen, setArchivedOpen] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)

  const options = useMemo<FilterOption[]>(() => {
    const needle = query.trim().toLowerCase()
    const matches = (project: SidebarProjectView): boolean =>
      !needle || project.displayName.toLowerCase().includes(needle) || project.workspaceRoot.toLowerCase().includes(needle)
    const recent = [...projects].sort(pickerOrder)
    const live = recent.filter((project) => !project.archived && matches(project))
    const archived = recent.filter((project) => project.archived && matches(project))
    const list: FilterOption[] = [{ kind: 'all' }, ...live.map((project) => ({ kind: 'project' as const, project }))]
    if ((counts.get(NO_PROJECT_ID) ?? 0) > 0 || value === NO_PROJECT_ID) list.push({ kind: 'none' })
    if (archived.length > 0) {
      list.push({ kind: 'archived-toggle', count: archived.length })
      if (archivedOpen || needle) list.push(...archived.map((project) => ({ kind: 'archived' as const, project })))
    }
    return [...list, ...ACTIONS]
  }, [archivedOpen, projects, query, counts, value])

  const safeActive = Math.min(active, options.length - 1)
  useEffect(() => setActive(0), [query])
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${safeActive}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [safeActive])

  const run = (option: FilterOption | undefined): void => {
    if (!option) return
    if (option.kind === 'all') onPick(null)
    else if (option.kind === 'none') onPick(NO_PROJECT_ID)
    else if (option.kind === 'project') onPick(option.project.projectId)
    else if (option.kind === 'archived-toggle') setArchivedOpen((previous) => !previous)
    else if (option.kind === 'add') onAdd()
    else onSettings(option.project.projectId)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((safeActive + step + options.length) % options.length)
    } else if (event.key === 'Enter') {
      if (isImeComposing(event)) return
      event.preventDefault()
      run(options[safeActive])
    } else if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      const option = options[safeActive]
      if (option?.kind === 'project' || option?.kind === 'archived') {
        event.preventDefault()
        onSettings(option.project.projectId)
      }
    }
  }

  const selectedKey = value === null ? 'all' : value === NO_PROJECT_ID ? 'none' : value

  return (
    <div className="nsp" data-testid="v3-project-filter-panel">
      <InputGroup variant="bare" className="nsp__search">
        <InputGroupAddon align="start">
          <Search size={14} aria-hidden="true" />
        </InputGroupAddon>
        <InputGroupInput
          autoFocus
          type="text"
          role="combobox"
          aria-label={t('sidebar.t3.filter.search')}
          aria-expanded="true"
          aria-controls="pf-list"
          aria-autocomplete="list"
          aria-activedescendant={`pf-opt-${safeActive}`}
          placeholder={t('sidebar.t3.filter.search')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
          autoComplete="off"
          spellCheck={false}
          data-testid="v3-project-filter-search"
        />
      </InputGroup>
      <div ref={listRef} id="pf-list" className="nsp__list" role="listbox" aria-label={t('sidebar.t3.filter.label')}>
        <div className="nsp__scroll">
        {options.slice(0, -ACTIONS.length).map((option, index) => {
          const selected = index === safeActive
          const common = {
            id: `pf-opt-${index}`,
            role: 'option',
            tabIndex: -1,
            'aria-selected': selected,
            'data-index': index,
            hoverHighlight: false,
            onMouseDown: (event: MouseEvent) => event.preventDefault(),
            onMouseMove: () => { if (index !== safeActive) setActive(index) },
            onClick: () => run(option)
          } as const
          const count = (key: string) => ((counts.get(key) ?? 0) > 0 ? <span className="nsp__count">{counts.get(key)}</span> : null)
          const badge = (key: string, icon: ReactElement) => <SelectedIcon selected={selectedKey === key} label={t('sidebar.t3.filter.current')}>{icon}</SelectedIcon>
          if (option.kind === 'all') {
            return <ListRow key="all" {...common} className="nsp__option" icon={badge('all', <Layers size={15} />)} data-testid="v3-project-filter-all">{t('sidebar.t3.filter.all')}</ListRow>
          }
          if (option.kind === 'none') {
            return <ListRow key="none" {...common} className="nsp__option" icon={badge('none', <FolderMinus size={15} />)} trailing={count(NO_PROJECT_ID)} data-testid="v3-project-filter-none">{t('sidebar.t3.filter.none')}</ListRow>
          }
          if (option.kind === 'add') return null
          if (option.kind === 'archived-toggle') {
            return (
              <ListRow key="archived-toggle" {...common} aria-expanded={archivedOpen || !!query.trim()} className="nsp__option nsp__option--first-action nsp__group-toggle" icon={<ChevronRight size={15} className="nsp__chevron" />} data-testid="v3-project-filter-archived">
                {t('sidebar.t3.filter.archived', { n: option.count })}
              </ListRow>
            )
          }
          const project = option.project
          return (
            <ListRow
              key={`${option.kind}:${project.projectId}`}
              {...common}
              className={option.kind === 'archived' ? 'nsp__option nsp__option--project nsp__option--manage nsp__option--muted' : 'nsp__option nsp__option--project nsp__option--manage'}
              icon={badge(option.kind === 'project' ? project.projectId : '', <ProjectFavicon project={{ projectId: project.projectId, displayName: project.displayName }} />)}
              description={<span title={project.workspaceRoot}>{project.workspaceRoot}</span>}
              onContextMenu={(event: MouseEvent) => {
                event.preventDefault()
                onSettings(project.projectId)
              }}
              trailing={
                <>
                  {count(project.projectId)}
                  {option.kind === 'project' ? (
                    <RowAction
                      label={project.pinned ? own.unpinProject : own.pinProject}
                      pressed={project.pinned}
                      className="nsp__pin"
                      testId="v3-project-filter-pin"
                      onPress={() => void setProjectPinned(project.projectId, !project.pinned).then((ok) => { if (!ok) useStore.getState().notify('error', own.pinFailed) })}
                    >
                      <Pin size={14} aria-hidden weight={project.pinned ? 'fill' : undefined} />
                    </RowAction>
                  ) : null}
                  <RowAction label={own.projectSettingsFor.replace('{name}', project.displayName)} testId="v3-project-filter-more" onPress={() => onSettings(project.projectId)}>
                    <Settings size={14} aria-hidden />
                  </RowAction>
                </>
              }
            >
              {project.displayName}
            </ListRow>
          )
        })}
        </div>
        <div className="nsp__actions" role="group">
          {ACTIONS.map((option, offset) => {
            const index = options.length - ACTIONS.length + offset
            return (
              <ListRow
                key={option.kind}
                id={`pf-opt-${index}`}
                role="option"
                tabIndex={-1}
                aria-selected={index === safeActive}
                data-index={index}
                hoverHighlight={false}
                className="nsp__option nsp__action"
                icon={<FolderPlus size={15} />}
                onMouseDown={(event: MouseEvent) => event.preventDefault()}
                onMouseMove={() => { if (index !== safeActive) setActive(index) }}
                onClick={() => run(option)}
                data-testid="v3-folder-manager-add"
              >
                {t('sidebar.t3.newPicker.addProject')}
              </ListRow>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function SelectedIcon({ selected, label, children }: { selected: boolean; label: string; children: ReactElement }): ReactElement {
  return (
    <span className="nsp__icon" data-selected={selected ? 'true' : undefined}>
      {children}
      {selected ? <span className="nsp__icon-badge" role="img" aria-label={label}><Check size={8} aria-hidden /></span> : null}
    </span>
  )
}

function RowAction({ label, pressed, className, testId, onPress, children }: { label: string; pressed?: boolean; className?: string; testId: string; onPress: () => void; children: ReactElement }): ReactElement {
  return (
    <span
      role="button"
      tabIndex={-1}
      className={className ? `nsp__more ${className}` : 'nsp__more'}
      aria-label={label}
      aria-pressed={pressed}
      data-pinned={pressed ? 'true' : undefined}
      data-testid={testId}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.stopPropagation()
        onPress()
      }}
    >
      {children}
    </span>
  )
}
