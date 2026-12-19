import { create } from 'zustand'

/** 浏览器的网页、每个终端等「面板里的一页」，直接画成右栏标签，面板内部不再有第二排标签 */
export interface PanelSubTab {
  id: string
  label: string
  detail?: string
  pageUrl?: string
  favicon?: string
  site?: string
  kind?: 'file'
  busy?: boolean
}

export interface PanelSubTabDragStart {
  button: number
  pointerId: number
  clientX: number
  clientY: number
}

export interface PanelSubTabActions {
  select: (id: string) => void
  close: (id: string) => void
  closeOthers?: (id: string) => void
  create?: () => void
  dragOut?: (id: string, start: PanelSubTabDragStart) => void
}

export interface PanelSubTabs {
  items: readonly PanelSubTab[]
  active: string | null
  actions: PanelSubTabActions
}

interface PanelSubTabsState {
  byKey: Record<string, PanelSubTabs>
  publish: (key: string, value: PanelSubTabs | null) => void
}

export function panelSubTabsKey(panelKey: string, surfaceId: string): string {
  return `${panelKey}\u0000${surfaceId}`
}

export const usePanelSubTabs = create<PanelSubTabsState>((set) => ({
  byKey: {},
  publish: (key, value) =>
    set((state) => {
      if (!value) {
        if (!(key in state.byKey)) return state
        const { [key]: _gone, ...rest } = state.byKey
        return { byKey: rest }
      }
      return { byKey: { ...state.byKey, [key]: value } }
    })
}))

export function panelSubTabsOf(panelKey: string, surfaceId: string): PanelSubTabs | undefined {
  const value = usePanelSubTabs.getState().byKey[panelSubTabsKey(panelKey, surfaceId)]
  return value && value.items.length ? value : undefined
}
