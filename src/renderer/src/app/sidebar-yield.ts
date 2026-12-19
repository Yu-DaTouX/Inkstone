import { useEffect, useRef } from 'react'
import { useUiV3 } from '../state/ui-v3'

export interface SidebarYieldState {
  needed: boolean
  yielded: boolean
}

export type SidebarYieldStep = { state: SidebarYieldState; open?: boolean }

// The right panel turns into an overlay when the chat would get too narrow.
// If closing the sidebar makes room, that is the gentler fix; the sidebar
// comes back once the panel no longer needs the room, unless the user
// reopened it by hand in between.
export function stepSidebarYield(prev: SidebarYieldState, needed: boolean, sidebarOpen: boolean, compact = false): SidebarYieldStep {
  if (needed && !prev.needed) return sidebarOpen ? { state: { needed, yielded: true }, open: false } : { state: { needed, yielded: false } }
  if (!needed && prev.needed && prev.yielded) return { state: { needed, yielded: false }, ...(sidebarOpen || compact ? {} : { open: true }) }
  if (prev.yielded && sidebarOpen) return { state: { needed, yielded: false } }
  return { state: { needed, yielded: prev.yielded } }
}

export function panelNeedsSidebarRoom(input: { panelOpen: boolean; compact: boolean; windowWidth: number; sidebarWidth: number; inlineMin: number }): boolean {
  const { panelOpen, compact, windowWidth, sidebarWidth, inlineMin } = input
  return panelOpen && !compact && windowWidth >= inlineMin && windowWidth - sidebarWidth - 1 < inlineMin
}

export function useSidebarYield(needed: boolean, sidebarOpen: boolean, compact: boolean): void {
  const state = useRef<SidebarYieldState>({ needed: false, yielded: false })
  useEffect(() => {
    const step = stepSidebarYield(state.current, needed, sidebarOpen, compact)
    state.current = step.state
    if (step.open !== undefined) useUiV3.getState().setSidebarOpen(step.open)
  }, [needed, sidebarOpen, compact])
}
