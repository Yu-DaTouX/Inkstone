import { useState, type JSX } from 'react'
import { useI18n, useT } from '../../i18n'
import { useStore } from '../../state/store'
import { Notice } from '../../ui'
import { FolderOpen } from '../../ui/icons'
import { Button } from '../../ui-coss/button'
import { FormDialog, FormDialogBody, FormDialogFooter, FormField } from '../../ui-coss/form-dialogs'
import { v3Text } from '../../app/v3-text'
import type { ProjectRecord } from '../../../../shared/ipc'
import { warnIfWorkspaceUnfit } from '../../lib/workspace-fit'
import { sameCwd } from './sidebar-model'

export async function setProjectArchived(projectId: string, archived: boolean): Promise<boolean> {
  const store = useStore.getState()
  const projects = (store.settings?.projects ?? []).map((item) =>
    item.id === projectId ? { ...item, archived, updatedAt: Date.now() } : item
  )
  try {
    await store.patchSettings({ projects })
    return true
  } catch {
    return false
  }
}

export async function ensureProjectForCwd(cwd: string): Promise<ProjectRecord | undefined> {
  const find = (): ProjectRecord | undefined => useStore.getState().settings?.projects.find((item) => sameCwd(item.cwd, cwd))
  const existing = find()
  if (existing) return existing
  const recent = useStore.getState().settings?.recentCwds ?? []
  try {
    await useStore.getState().patchSettings({ recentCwds: [cwd, ...recent.filter((item) => item !== cwd)] })
  } catch {
    return undefined
  }
  return find()
}

export function ProjectDirectoryDialog({ project, onClose }: { project: ProjectRecord; onClose: () => void }): JSX.Element {
  const t = useT()
  const { lang } = useI18n()
  const text = v3Text(lang)
  const [cwd, setCwd] = useState(project.cwd)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const save = async (): Promise<void> => {
    if (busy || !cwd.trim()) return
    setBusy(true)
    setError('')
    try {
      const result = await window.yan.changeProjectDirectory({ projectId: project.id, expectedCwd: project.cwd, cwd })
      if (!result.ok) {
        setError(result.error)
        return
      }
      useStore.getState().applyServerSettings(result.settings)
      void useStore.getState().refreshSessions()
      warnIfWorkspaceUnfit(cwd.trim(), t)
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <FormDialog
      scrim={false}
      busy={busy}
      title={t('rail.changeDirectory')}
      description={t('rail.directoryProject', { name: project.name || project.cwd })}
      onClose={onClose}
      testId="v3-project-directory"
    >
      <FormDialogBody>
        <FormField label={t('rail.directoryOld')} value={project.cwd} onChange={() => undefined} readOnly mono />
        <FormField
          label={t('rail.directoryNew')}
          hint={t('rail.directoryDescription')}
          value={cwd}
          onChange={setCwd}
          onEnter={() => void save()}
          disabled={busy}
          autoFocus
          mono
          data-testid="v3-project-directory-input"
          addon={
            <Button
              variant="outline"
              size="icon-sm"
              disabled={busy}
              aria-label={t('rail.directoryBrowse')}
              title={t('rail.directoryBrowse')}
              onClick={async () => {
                const selected = await window.yan.pickCwd().catch(() => null)
                if (selected) setCwd(selected)
              }}
            >
              <FolderOpen aria-hidden="true" />
            </Button>
          }
        />
        {error ? <Notice tone="fail" compact data-testid="v3-project-directory-error">{error}</Notice> : null}
      </FormDialogBody>
      <FormDialogFooter>
        <Button variant="ghost" onClick={onClose} disabled={busy}>{text.cancel}</Button>
        <Button disabled={!cwd.trim()} loading={busy} onClick={() => void save()} data-testid="v3-project-directory-save">
          {t('rail.directorySave')}
        </Button>
      </FormDialogFooter>
    </FormDialog>
  )
}
