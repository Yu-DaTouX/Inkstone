import { create } from 'zustand'

/** 分屏里每个会话自己的会话栏、右栏尺寸；不分屏时仍用全局那一份，两边互不影响 */
export interface PaneLayoutEntry {
  /** 会话栏开关；没动过就跟「外观」里的设置走 */
  bar?: boolean
  /** 放不下时点开的，浮在这一格的对话上；关掉才清，窗口变窄再恢复、关了分屏再开都还在 */
  barOver?: boolean
  barWidth?: number
  panelWidth?: number
  dockLeft?: number
  dockBottom?: number
}

export const PANE_LAYOUT_KEY = 'inkstone.v3.paneLayout'
export const PANE_LAYOUT_LIMIT = 100
const PANE_SIZE_MAX = 4000

interface PaneLayoutState {
  byKey: Record<string, PaneLayoutEntry>
  /** 记下这个会话在分屏里出现过：关掉分屏后它仍用自己的右栏，不退回首页那一份 */
  adopt: (key: string) => void
  patch: (key: string, next: PaneLayoutEntry) => void
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

const size = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= PANE_SIZE_MAX ? Math.round(value) : undefined)

export function sanitizePaneLayout(value: unknown): Record<string, PaneLayoutEntry> {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? (value as { version?: unknown; byKey?: unknown }) : null
  if (raw?.version !== 1 || !raw.byKey || typeof raw.byKey !== 'object' || Array.isArray(raw.byKey)) return {}
  const out: Record<string, PaneLayoutEntry> = {}
  for (const [key, item] of Object.entries(raw.byKey as Record<string, unknown>).slice(-PANE_LAYOUT_LIMIT)) {
    if (!key || !item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const next: PaneLayoutEntry = {}
    if (typeof entry.bar === 'boolean') next.bar = entry.bar
    if (entry.barOver === true) next.barOver = true
    for (const field of ['barWidth', 'panelWidth', 'dockLeft', 'dockBottom'] as const) {
      const value = size(entry[field])
      if (value !== undefined) next[field] = value
    }
    out[key] = next
  }
  return out
}

export function readPaneLayout(store: Pick<Storage, 'getItem'> | null = storage()): Record<string, PaneLayoutEntry> {
  try {
    return sanitizePaneLayout(JSON.parse(store?.getItem(PANE_LAYOUT_KEY) ?? 'null'))
  } catch {
    return {}
  }
}

export function writePaneLayout(byKey: Record<string, PaneLayoutEntry>, store: Pick<Storage, 'setItem'> | null = storage()): void {
  try {
    store?.setItem(PANE_LAYOUT_KEY, JSON.stringify({ version: 1, byKey }))
  } catch {
  }
}

// 最近改过的排在最后，超出上限时丢掉最早的
function withEntry(byKey: Record<string, PaneLayoutEntry>, key: string, entry: PaneLayoutEntry): Record<string, PaneLayoutEntry> {
  const { [key]: _old, ...rest } = byKey
  const keys = Object.keys(rest)
  const kept = keys.length < PANE_LAYOUT_LIMIT ? rest : Object.fromEntries(keys.slice(keys.length - PANE_LAYOUT_LIMIT + 1).map((item) => [item, rest[item]]))
  return { ...kept, [key]: entry }
}

export const usePaneLayout = create<PaneLayoutState>((set, get) => ({
  byKey: readPaneLayout(),
  adopt: (key) => {
    if (key && !get().byKey[key]) set({ byKey: withEntry(get().byKey, key, {}) })
  },
  patch: (key, next) => {
    if (!key) return
    const current = get().byKey[key] ?? {}
    if (get().byKey[key] && (Object.keys(next) as (keyof PaneLayoutEntry)[]).every((field) => current[field] === next[field])) return
    set({ byKey: withEntry(get().byKey, key, { ...current, ...next }) })
  }
}))

let saveTimer: ReturnType<typeof setTimeout> | null = null
usePaneLayout.subscribe((state, previous) => {
  if (state.byKey === previous.byKey) return
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    writePaneLayout(usePaneLayout.getState().byKey)
  }, 150)
})
