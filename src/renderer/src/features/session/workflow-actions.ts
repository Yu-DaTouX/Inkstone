import { create } from 'zustand'
import { usePanelKey, useRightPanel, workflowSurface } from '../../state/right-panel'
import { openPanelSurface } from '../workbench/panel-actions'

interface WorkflowFocus {
  runId: string | null
  index: number
  nonce: number
  set: (runId: string, index: number) => void
}

export const useWorkflowFocus = create<WorkflowFocus>((set) => ({
  runId: null,
  index: -1,
  nonce: 0,
  set: (runId, index) => set((state) => ({ runId, index, nonce: state.nonce + 1 }))
}))

/** 打开右栏的工作流详情；给了 index 就展开并滚到那次 model() 调用 */
export function openWorkflowPane(runId: string, name: string, index?: number): void {
  openPanelSurface(workflowSurface(runId, name))
  if (index !== undefined && index >= 0) useWorkflowFocus.getState().set(runId, index)
}

export function useWorkflowPaneShown(runId: string): boolean {
  const key = usePanelKey()
  return useRightPanel((s) => {
    const entry = s.byKey[key]
    return !!entry?.open && entry.active === `workflow:${runId}`
  })
}
