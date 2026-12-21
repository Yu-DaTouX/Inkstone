import { useCallback, useEffect, useRef, useState } from 'react'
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

// 右栏等侧栏让完位才挂：侧栏开着、马上要为右栏收起，或已经收起（自动让位或手动收）但还在淡出占位时先不挂，
// 否则侧栏淡出期间行宽不够，右栏会先开成 Sheet、淡出结束再换成 inline。needed 已包含“侧栏退完能并排”。
// 只延迟右栏本身，已有的左、下磁贴照常显示
export function sidebarYieldHolds(state: SidebarYieldState, needed: boolean, sidebarOpen: boolean, sidebarLaidOut: boolean): boolean {
  if (!needed || !sidebarLaidOut) return false
  return sidebarOpen ? !state.needed : true
}

const IDLE: SidebarYieldState = { needed: false, yielded: false }

// 渲染期要读让位状态（判断是否先不挂右栏），状态放在 useState；实际推进在 useSidebarYield 的副作用里
export function useSidebarYieldState(): [SidebarYieldState, (state: SidebarYieldState) => void] {
  const [state, setState] = useState<SidebarYieldState>(IDLE)
  const publish = useCallback((next: SidebarYieldState) => setState((prev) => (prev.needed === next.needed && prev.yielded === next.yielded ? prev : next)), [])
  return [state, publish]
}

export function useSidebarYield(needed: boolean, sidebarOpen: boolean, compact: boolean, publish: (state: SidebarYieldState) => void): void {
  const state = useRef<SidebarYieldState>(IDLE)
  useEffect(() => {
    const step = stepSidebarYield(state.current, needed, sidebarOpen, compact)
    state.current = step.state
    publish(step.state)
    if (step.open !== undefined) useUiV3.getState().setSidebarOpen(step.open)
  }, [needed, sidebarOpen, compact, publish])
}
