import { create } from 'zustand'
import { useStore } from '../../state/store'

interface ProjectSettingsTarget {
  projectId: string | null
  setProjectId: (projectId: string | null) => void
}

export const useProjectSettingsTarget = create<ProjectSettingsTarget>((set) => ({
  projectId: null,
  setProjectId: (projectId) => set({ projectId })
}))

export function openProjectSettings(projectId: string): void {
  useProjectSettingsTarget.getState().setProjectId(projectId)
  useStore.getState().openSettings('projects')
}
