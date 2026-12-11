import { ArchiveRestore, FolderGit2, Link, Pin, PinOff, Plus, Settings } from '../../ui/icons'
import type { ReactElement, RefObject } from 'react'
import type { ProjectRecord } from '../../../../shared/ipc'
import { useI18n, useT } from '../../i18n'
import { useStore } from '../../state/store'
import { Menu, MenuItem, MenuPopup, MenuSeparator } from '../../ui-coss/menu'
import { v3Text } from '../../app/v3-text'
import { openProjectSettings } from '../projects/project-settings-target'
import { setProjectArchived } from './ProjectHeader'
import { sidebarText } from './sidebar-text'
import { useGitFolder } from '../../lib/git-folder'

interface Props {
  project: ProjectRecord
  anchor: RefObject<HTMLElement | null>
  open: boolean
  onOpenChange: (open: boolean) => void
  onNew: () => void
  onNewWorktree: () => void
}

export async function setProjectPinned(projectId: string, pinned: boolean): Promise<boolean> {
  const state = useStore.getState()
  try {
    await state.patchSettings({
      projects: (state.settings?.projects ?? []).map((item) => {
        if (item.id !== projectId) return item
        const next: ProjectRecord = { ...item, pinned }
        if (!pinned) delete next.pinned
        return next
      })
    })
    return true
  } catch {
    return false
  }
}

export function ProjectMenu({ project, anchor, open, onOpenChange, onNew, onNewWorktree }: Props): ReactElement {
  const t = useT()
  const { lang } = useI18n()
  const text = v3Text(lang)
  const own = sidebarText(lang)
  const git = useGitFolder(project.cwd, open && !project.archived)
  const notify = (message: string): void => useStore.getState().notify('error', message)

  const act = (key: string): void => {
    onOpenChange(false)
    if (key === 'new') onNew()
    else if (key === 'new-worktree') onNewWorktree()
    else if (key === 'copy') void navigator.clipboard.writeText(project.cwd).catch((cause) => notify(String(cause)))
    else if (key === 'pin' || key === 'unpin') void setProjectPinned(project.id, key === 'pin').then((ok) => { if (!ok) notify(own.pinFailed) })
    else if (key === 'restore') void setProjectArchived(project.id, false).then((ok) => { if (!ok) notify(own.restoreProjectFailed) })
    else if (key === 'settings') openProjectSettings(project.id)
  }

  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      <MenuPopup anchor={anchor} align="end" aria-label={own.projectMenu} testId="v3-project-menu">
        {!project.archived ? <MenuItem id="new" icon={<Plus size={14} />} onClick={() => act('new')}>{text.newInProject}</MenuItem> : null}
        {git ? <MenuItem id="new-worktree" icon={<FolderGit2 size={14} />} data-testid="v3-project-new-worktree" onClick={() => act('new-worktree')}>{own.newInWorktree}</MenuItem> : null}
        {!project.archived ? <MenuSeparator /> : null}
        <MenuItem id="copy" icon={<Link size={14} />} onClick={() => act('copy')}>{t('rail.copyPath')}</MenuItem>
        {project.archived
          ? <MenuItem key="restore" id="restore" icon={<ArchiveRestore size={14} />} onClick={() => act('restore')}>{own.restoreProject}</MenuItem>
          : project.pinned
            ? <MenuItem key="unpin" id="unpin" icon={<PinOff size={14} />} data-testid="v3-project-unpin" onClick={() => act('unpin')}>{own.unpinProject}</MenuItem>
            : <MenuItem key="pin" id="pin" icon={<Pin size={14} />} data-testid="v3-project-pin" onClick={() => act('pin')}>{own.pinProject}</MenuItem>}
        <MenuItem id="settings" icon={<Settings size={14} />} data-testid="v3-project-settings" onClick={() => act('settings')}>{own.projectSettings}</MenuItem>
      </MenuPopup>
    </Menu>
  )
}
