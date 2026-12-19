import type { TabSurface } from '../components/right-panel/TabChip'
import type { PanelSubTabs } from '../../state/panel-subtabs'

export interface PanelChip {
  surfaceId: string
  subId: string | null
}

export interface ExpandedPanelTabs {
  tabs: TabSurface[]
  chips: Map<string, PanelChip>
  activeId: string | null
}

export function subChipId(surfaceId: string, subId: string): string {
  return `${surfaceId}#${subId}`
}

/** 有内部页的面板（浏览器、终端）展开成一页一个标签；当前页对应的标签算作选中 */
export function expandPanelTabs(
  tabs: readonly TabSurface[],
  activeSurface: string | null,
  subsOf: (surfaceId: string) => PanelSubTabs | undefined
): ExpandedPanelTabs {
  const out: TabSurface[] = []
  const chips = new Map<string, PanelChip>()
  let activeId = activeSurface
  for (const tab of tabs) {
    const subs = subsOf(tab.id)
    if (!subs?.items.length) {
      out.push(tab)
      chips.set(tab.id, { surfaceId: tab.id, subId: null })
      continue
    }
    const current = subs.items.some((item) => item.id === subs.active) ? subs.active : subs.items[0].id
    for (const item of subs.items) {
      const id = subChipId(tab.id, item.id)
      const badge = tab.badge ?? (item.busy ? 'pending' : undefined)
      out.push({
        id,
        kind: item.kind ?? tab.kind,
        label: item.label,
        detail: item.detail || item.label,
        panelId: tab.id,
        ...(badge ? { badge } : {}),
        ...(item.pageUrl || item.favicon ? { faviconUrl: item.pageUrl ?? item.favicon, capturedFavicon: item.favicon } : {}),
        ...(item.site ? { siteName: item.site } : {})
      })
      chips.set(id, { surfaceId: tab.id, subId: item.id })
      if (tab.id === activeSurface && item.id === current) activeId = id
    }
  }
  return { tabs: out, chips, activeId }
}

/** 标签条按标签算出的落点换成面板顺序：同一面板的几页一起挪，落点前出现过几个别的面板就排第几 */
export function surfaceMoveIndex(order: readonly string[], chips: ReadonlyMap<string, PanelChip>, chipId: string, toIndex: number): number {
  const dragged = chips.get(chipId)?.surfaceId ?? chipId
  const before = new Set<string>()
  for (const id of order.filter((item) => item !== chipId).slice(0, Math.max(0, toIndex))) {
    const surface = chips.get(id)?.surfaceId ?? id
    if (surface !== dragged) before.add(surface)
  }
  return before.size
}

export function stepChip(order: readonly string[], activeId: string | null, delta: number): string | null {
  if (!order.length) return null
  const index = Math.max(0, order.indexOf(activeId ?? ''))
  return order[(index + delta + order.length * 4) % order.length]
}
