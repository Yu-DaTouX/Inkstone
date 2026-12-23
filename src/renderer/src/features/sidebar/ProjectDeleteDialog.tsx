import { useEffect, useState, type ReactElement } from 'react'
import type { ProjectRecord, SessionSummary } from '../../../../shared/ipc'
import { useT } from '../../i18n'
import { useStore } from '../../state/store'
import { Notice } from '../../ui'
import { Button } from '../../ui-coss/button'
import { FormDialog, FormDialogBody, FormDialogFooter, FormDialogText } from '../../ui-coss/form-dialogs'
import { sameCwd } from './sidebar-model'
import { viewingSessionPath } from './session-advance'
import { useUiV3 } from '../../state/ui-v3'
import { sameSessionPathLoose } from './session-nav'

type SessionRef = Pick<SessionSummary, 'id' | 'path' | 'cwd' | 'projectId' | 'archivedAt'>

export function sessionsOfProject<T extends Pick<SessionSummary, 'projectId' | 'cwd'>>(sessions: readonly T[], projects: readonly ProjectRecord[], project: ProjectRecord): T[] {
  const known = new Set(projects.map((item) => item.id))
  return sessions.filter((session) =>
    session.projectId === project.id ||
    ((!session.projectId || !known.has(session.projectId)) && !!session.cwd && sameCwd(session.cwd, project.cwd))
  )
}

export async function removeProject(project: ProjectRecord): Promise<boolean> {
  const state = useStore.getState()
  const settings = state.settings
  if (!settings) return false
  const others = settings.projects.filter((item) => item.id !== project.id)
  const shared = others.some((item) => sameCwd(item.cwd, project.cwd))
  const fallback = others.find((item) => !item.archived)?.cwd
  try {
    await state.patchSettings({
      projects: others,
      projectNames: Object.fromEntries(Object.entries(settings.projectNames).filter(([path]) => shared || !sameCwd(path, project.cwd))),
      recentCwds: settings.recentCwds.filter((path) => shared || !sameCwd(path, project.cwd)),
      ...(!shared && fallback && sameCwd(settings.cwd, project.cwd) ? { cwd: fallback } : {})
    })
  } catch {
    return false
  }
  return !useStore.getState().settings?.projects.some((item) => item.id === project.id || sameCwd(item.cwd, project.cwd))
}

export function ProjectDeleteDialog({ project, name, onClose }: { project: ProjectRecord; name: string; onClose: () => void }): ReactElement {
  const t = useT()
  const sessions = useStore((s) => s.sessions)
  const projects = useStore((s) => s.settings?.projects ?? [])
  const [refs, setRefs] = useState<SessionRef[] | null>(null)
  const mine: SessionRef[] = sessionsOfProject(refs ?? sessions, projects, project)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    void window.yan.listAllSessionRefs().then((list) => { if (alive) setRefs(list) }).catch(() => undefined)
    return () => { alive = false }
  }, [])

  const run = async (withSessions: boolean): Promise<void> => {
    setBusy(true)
    setError('')
    const state = useStore.getState()
    let targets: SessionRef[] = []
    if (withSessions || project.archived) {
      try {
        const latest = await window.yan.listAllSessionRefs()
        targets = sessionsOfProject(latest, useStore.getState().settings?.projects ?? projects, project)
        // 不删按钮上没算进去的会话：数量变了就更新显示，让用户再点一次
        const shown = new Set(mine.map((session) => session.path))
        if (withSessions && targets.some((session) => !shown.has(session.path))) {
          setRefs(latest)
          setBusy(false)
          return
        }
      } catch {
        setError(t('rail.deleteProjectFailed'))
        setBusy(false)
        return
      }
    }
    if (withSessions) {
      const viewing = viewingSessionPath()
      if (viewing && targets.some((session) => sameSessionPathLoose(session.path, viewing))) {
        useUiV3.getState().navigate({ name: 'chat' })
        const opened = await state.newSession({ scope: 'global' })
        const after = viewingSessionPath()
        if (!opened.ok || (after && targets.some((session) => sameSessionPathLoose(session.path, after)))) {
          setError(t('rail.deleteProjectFailed'))
          setBusy(false)
          return
        }
      }
    }
    if (!withSessions && project.archived) {
      for (const session of targets) if (!session.archivedAt) await state.setSessionArchived(session.id, true)
    }
    const ok = await removeProject(project)
    if (!ok) {
      setError(t('rail.deleteProjectFailed'))
      setBusy(false)
      return
    }
    if (withSessions) for (const session of targets) await state.deleteSession(session.path)
    await state.refreshSessions()
    onClose()
  }

  return (
    <FormDialog
      scrim={false}
      dismissible
      busy={busy}
      size="sm"
      title={t('rail.deleteProjectTitle')}
      description={t('rail.deleteProjectExplain', { name })}
      onClose={onClose}
      testId="v3-project-delete"
    >
      {mine.length > 0 || error ? (
        <FormDialogBody>
          {mine.length > 0 ? <FormDialogText>{t(project.archived ? 'rail.deleteProjectSessionsArchived' : 'rail.deleteProjectSessions', { n: mine.length })}</FormDialogText> : null}
          {error ? <Notice tone="fail" compact>{error}</Notice> : null}
        </FormDialogBody>
      ) : null}
      <FormDialogFooter>
        <Button variant="ghost" onClick={onClose} disabled={busy}>{t('rail.deleteProjectCancel')}</Button>
        {mine.length > 0 ? <Button variant="destructive-outline" onClick={() => void run(true)} disabled={busy} data-testid="v3-project-delete-with-sessions">{t('rail.deleteProjectWithSessions', { n: mine.length })}</Button> : null}
        <Button variant={mine.length > 0 ? 'outline' : 'destructive-outline'} onClick={() => void run(false)} disabled={busy} data-testid="v3-project-delete-confirm">
          {t(mine.length > 0 ? 'rail.deleteProjectKeep' : 'rail.deleteProjectAction')}
        </Button>
      </FormDialogFooter>
    </FormDialog>
  )
}
