import type { ProjectRecord } from '../../../shared/ipc'
import { useStore, type Store } from '../state/store'

type ProjectSource = Pick<Store, 'runners' | 'activeRunnerId' | 'settings'>

export function currentProjectOf(state: ProjectSource): ProjectRecord | undefined {
  const projectId = state.runners.find((entry) => entry.id === state.activeRunnerId || entry.runId === state.activeRunnerId)?.projectId
  return projectId ? state.settings?.projects.find((project) => project.id === projectId && !project.archived) : undefined
}

export async function newSessionHere(): Promise<void> {
  const store = useStore.getState()
  const project = currentProjectOf(store)
  if (!project) {
    await store.newSession({ scope: 'global' })
    return
  }
  const created = await store.newSession({ cwd: project.cwd, projectId: project.id, scope: 'project' })
  if (created.ok) await useStore.getState().refreshSessions()
}
