import type { Connection } from './client'

export type ThemePref = 'system' | 'light' | 'dark' | 'oled'
export type SidebarLayoutPref = 'grouped' | 'flat'

const KEY_CONNECTIONS = 'inkstone.remote.connections.v1'
const KEY_ACTIVE_ID = 'inkstone.remote.activeId.v1'
const KEY_THEME = 'inkstone.remote.theme'
const KEY_SIDEBAR_LAYOUT = 'inkstone.remote.sidebarLayout.v1'
const KEY_HOME_BY_PROJECT = 'inkstone.remote.homeByProject.v1'
const KEY_PANE_WIDTHS = 'inkstone.remote.paneWidths.v1'
const KEY_HALF_FOLD = 'inkstone.remote.halfFold.v1'

export type PaneWidths = { side?: number; panel?: number }

/** 左栏、右栏拖出来的宽度（像素），下次打开沿用 */
export function loadPaneWidths(): PaneWidths {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY_PANE_WIDTHS) ?? '{}') as Record<string, unknown>
    const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : undefined)
    return { side: num(raw.side), panel: num(raw.panel) }
  } catch {
    return {}
  }
}

export function savePaneWidths(widths: PaneWidths): void {
  try {
    localStorage.setItem(KEY_PANE_WIDTHS, JSON.stringify({ ...loadPaneWidths(), ...widths }))
  } catch {}
}

/** 手动半折模式：浏览器不报折痕时（iPhone 折叠屏的 Safari 默认如此），由用户自己打开，按屏幕正中当折痕 */
export function loadHalfFold(): boolean {
  try {
    return localStorage.getItem(KEY_HALF_FOLD) === '1'
  } catch {
    return false
  }
}

export function saveHalfFold(on: boolean): void {
  try {
    if (on) localStorage.setItem(KEY_HALF_FOLD, '1')
    else localStorage.removeItem(KEY_HALF_FOLD)
  } catch {}
}

export function loadSidebarLayout(): SidebarLayoutPref {
  try {
    return localStorage.getItem(KEY_SIDEBAR_LAYOUT) === 'flat' ? 'flat' : 'grouped'
  } catch {
    return 'grouped'
  }
}

export function saveSidebarLayout(layout: SidebarLayoutPref): void {
  try {
    localStorage.setItem(KEY_SIDEBAR_LAYOUT, layout)
  } catch {}
}

/** 手机首页默认按状态排：先看等你处理的和刚做完的 */
export function loadHomeByProject(): boolean {
  try {
    return localStorage.getItem(KEY_HOME_BY_PROJECT) === '1'
  } catch {
    return false
  }
}

export function saveHomeByProject(on: boolean): void {
  try {
    if (on) localStorage.setItem(KEY_HOME_BY_PROJECT, '1')
    else localStorage.removeItem(KEY_HOME_BY_PROJECT)
  } catch {}
}

export function loadConnections(): Connection[] {
  try {
    const raw = localStorage.getItem(KEY_CONNECTIONS)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as Connection[]) : []
  } catch {
    return []
  }
}

export function saveConnections(list: Connection[]): void {
  try {
    localStorage.setItem(KEY_CONNECTIONS, JSON.stringify(list))
  } catch {}
}

export function loadActiveConnectionId(): string | null {
  try {
    return localStorage.getItem(KEY_ACTIVE_ID)
  } catch {
    return null
  }
}

export function saveActiveConnectionId(id: string | null): void {
  try {
    if (id) localStorage.setItem(KEY_ACTIVE_ID, id)
    else localStorage.removeItem(KEY_ACTIVE_ID)
  } catch {}
}

export function loadThemePref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY_THEME)
    if (v === 'light' || v === 'dark' || v === 'oled' || v === 'system') return v
  } catch {}
  return 'system'
}

export function saveThemePref(pref: ThemePref): void {
  try {
    localStorage.setItem(KEY_THEME, pref)
  } catch {}
  applyThemePref(pref)
}

export function applyThemePref(pref: ThemePref): void {
  const dark = pref === 'dark' || pref === 'oled' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  if (pref === 'oled') document.documentElement.dataset.dark = 'oled'
  else delete document.documentElement.dataset.dark
}
