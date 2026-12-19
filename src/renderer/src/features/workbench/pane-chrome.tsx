import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { DragStart } from '../sidebar/session-drag'
import type { RightPanelSurface } from '../../state/right-panel'
import type { PanelSubTab, PanelSubTabActions, PanelSubTabs } from '../../state/panel-subtabs'

export interface PaneMenuItem {
  id: string
  label: string
  icon?: ReactNode
  checked?: boolean
  disabled?: boolean
  items?: readonly PaneMenuItem[]
  onAction: () => void
}

export interface PaneChrome {
  title: HTMLElement | null
  tools: HTMLElement | null
  setMenu: (source: string, items: readonly PaneMenuItem[]) => void
  detach?: (start: DragStart, surface: RightPanelSurface, label: string) => void
  /** 面板把自己的几页交给右栏标签条去画 */
  setSubTabs?: (value: PanelSubTabs | null) => void
  /** 关掉这个面板所在的右栏标签 */
  close?: () => void
}

export const PaneChromeContext = createContext<PaneChrome | null>(null)

export function usePaneChrome(): PaneChrome | null {
  return useContext(PaneChromeContext)
}

export function PaneTitle({ children }: { children: ReactNode }): ReactNode {
  const chrome = usePaneChrome()
  return chrome?.title ? createPortal(children, chrome.title) : null
}

export function PaneTools({ children }: { children: ReactNode }): ReactNode {
  const chrome = usePaneChrome()
  return chrome?.tools ? createPortal(children, chrome.tools) : null
}

export function paneMenuSignature(items: readonly PaneMenuItem[]): string {
  return items
    .map((item) => `${item.id}:${item.label}:${item.checked === undefined ? '' : item.checked ? 1 : 0}:${item.disabled ? 1 : 0}${item.items ? `[${paneMenuSignature(item.items)}]` : ''}`)
    .join('|')
}

function findPaneMenuItem(items: readonly PaneMenuItem[], id: string): PaneMenuItem | undefined {
  for (const item of items) {
    if (item.id === id) return item
    const nested = item.items ? findPaneMenuItem(item.items, id) : undefined
    if (nested) return nested
  }
  return undefined
}

function bindPaneMenu(items: readonly PaneMenuItem[], latest: { current: readonly PaneMenuItem[] }): PaneMenuItem[] {
  return items.map((item) => ({
    ...item,
    items: item.items ? bindPaneMenu(item.items, latest) : undefined,
    onAction: () => findPaneMenuItem(latest.current, item.id)?.onAction()
  }))
}

export function usePaneMenu(source: string, items: readonly PaneMenuItem[]): void {
  const chrome = usePaneChrome()
  const setMenu = chrome?.setMenu
  const latest = useRef(items)
  latest.current = items
  const signature = paneMenuSignature(items)
  useEffect(() => {
    if (!setMenu) return undefined
    setMenu(source, bindPaneMenu(latest.current, latest))
    return undefined
  }, [setMenu, source, signature])
  useEffect(() => {
    if (!setMenu) return undefined
    return () => setMenu(source, [])
  }, [setMenu, source])
}

export interface PaneSubTabsInput {
  items: readonly PanelSubTab[]
  active: string | null
  actions: PanelSubTabActions
}

export function usePaneSubTabs(value: PaneSubTabsInput | null): void {
  const chrome = usePaneChrome()
  const publish = chrome?.setSubTabs
  const latest = useRef(value)
  latest.current = value
  const has = value
    ? `${value.actions.closeOthers ? 'o' : ''}${value.actions.create ? 'c' : ''}${value.actions.dragOut ? 'd' : ''}`
    : '-'
  const actions = useMemo<PanelSubTabActions>(() => {
    const now = (): PanelSubTabActions | undefined => latest.current?.actions
    return {
      select: (id) => now()?.select(id),
      close: (id) => now()?.close(id),
      ...(has.includes('o') ? { closeOthers: (id: string) => now()?.closeOthers?.(id) } : {}),
      ...(has.includes('c') ? { create: () => now()?.create?.() } : {}),
      ...(has.includes('d') ? { dragOut: (id: string, start: DragStart) => now()?.dragOut?.(id, start) } : {})
    }
  }, [has])
  const signature = value ? JSON.stringify([value.items, value.active]) : ''
  useEffect(() => {
    if (!publish) return
    const current = latest.current
    publish(current ? { items: current.items, active: current.active, actions } : null)
  }, [publish, signature, actions])
  useEffect(() => {
    if (!publish) return undefined
    return () => publish(null)
  }, [publish])
}
