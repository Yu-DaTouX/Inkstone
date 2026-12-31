import { trackPointerDrag, type DragStart } from '../sidebar/session-drag'
import { labelGhost, setSplitBadge } from '../split/split-drag'
import type { DropBadge, DropRect } from '../split/split-drop-model'
import { useStore } from '../../state/store'
import type { PanelLayout } from '../../state/panel-layout'
import {
  currentPanelEntry,
  insertSurfaceNear,
  moveSurfaceToDock,
  moveSurfaceToGroup,
  moveSurfaceToRight,
  panelActionsFor,
  panelEntryOf,
  panelGroups,
  panelSizesOf,
  rightGroupCount,
  splitSurface,
  useRightPanel,
  type PanelActions,
  type PanelEdgeDock,
  type PanelPane,
  type RightPanelEntry,
  type RightPanelSurface
} from '../../state/right-panel'

export type PanelTabDrop =
  | { kind: 'edge'; side: 'left' | 'right' }
  | { kind: 'group'; index: number }
  | { kind: 'split'; index: number }
  | { kind: 'dock'; side: PanelEdgeDock }
  | { kind: 'right' }

export interface PanelTabDragText {
  splitLeft: string
  splitRight: string
  moveHere: string
  toDockLeft: string
  toDockBottom: string
  toRightPanel: string
}

export interface PanelDropLayout {
  columns: readonly DropRect[]
  chat: DropRect | null
  left: DropRect | null
  bottom: DropRect | null
}

const EDGE_SHARE = 0.25
const CHAT_SIDE_SHARE = 0.25
const CHAT_BOTTOM_SHARE = 0.3
const DOCK_PREVIEW_SHARE = 0.5
const INSET_PX = 8
const OVERLAY_TOKEN = 'rp-tab-drag'

export function samePanelTabDrop(a: PanelTabDrop | null, b: PanelTabDrop | null): boolean {
  if (a === null || b === null) return a === b
  if (a.kind !== b.kind) return false
  if (a.kind === 'edge' && b.kind === 'edge') return a.side === b.side
  if (a.kind === 'dock' && b.kind === 'dock') return a.side === b.side
  if ((a.kind === 'group' || a.kind === 'split') && (b.kind === 'group' || b.kind === 'split')) return a.index === b.index
  return true
}

const inside = (rect: DropRect | null, x: number, y: number): boolean =>
  !!rect && x >= rect.left && x < rect.left + rect.width && y >= rect.top && y < rect.top + rect.height

export function panelTabDropZone(
  columns: readonly DropRect[],
  x: number,
  y: number,
  source = -1,
  sourceHead: DropRect | null = null
): PanelTabDrop | null {
  if (!columns.length) return null
  const first = columns[0]
  const last = columns[columns.length - 1]
  if (y < first.top || y >= first.top + first.height) return null
  if (x < first.left) return { kind: 'edge', side: 'left' }
  if (x >= last.left + last.width) return null
  if (sourceHead && inside(sourceHead, x, y)) return null
  const at = columns.findIndex((rect) => x >= rect.left && x < rect.left + rect.width)
  if (at < 0) return null
  const rect = columns[at]
  if (at === 0 && x < rect.left + rect.width * EDGE_SHARE) return { kind: 'edge', side: 'left' }
  if (at === columns.length - 1 && x >= rect.left + rect.width * (1 - EDGE_SHARE)) return { kind: 'edge', side: 'right' }
  if (at === source) return { kind: 'split', index: at }
  return { kind: 'group', index: at }
}

export function panelDropZone(layout: PanelDropLayout, x: number, y: number, source = -1, sourceHead: DropRect | null = null): PanelTabDrop | null {
  if (inside(layout.left, x, y)) return { kind: 'dock', side: 'left' }
  if (inside(layout.bottom, x, y)) return { kind: 'dock', side: 'bottom' }
  const chat = layout.chat
  if (chat && inside(chat, x, y)) {
    if (x < chat.left + chat.width * CHAT_SIDE_SHARE) return { kind: 'dock', side: 'left' }
    if (y >= chat.top + chat.height * (1 - CHAT_BOTTOM_SHARE)) return { kind: 'dock', side: 'bottom' }
    if (x >= chat.left + chat.width * (1 - CHAT_SIDE_SHARE)) return { kind: 'right' }
    return null
  }
  return panelTabDropZone(layout.columns, x, y, source, sourceHead)
}

export function droppedEntry(entry: RightPanelEntry, id: string, drop: PanelTabDrop): RightPanelEntry {
  if (drop.kind === 'dock') return moveSurfaceToDock(entry, id, drop.side)
  if (drop.kind === 'right') return moveSurfaceToRight(entry, id)
  if (drop.kind === 'split') {
    const group = panelGroups(entry)[drop.index]
    return group && group.surfaces.length > 1 && group.surfaces.some((item) => item.id === id) ? splitSurface(entry, id) : entry
  }
  const target = drop.kind === 'group' ? drop.index : drop.side === 'left' ? -1 : panelGroups(entry).length
  return moveSurfaceToGroup(entry, id, target)
}

export interface PanelFrame {
  right: number
  top: number
  height: number
}

/** 放下后右栏的宽度取自与外壳相同的布局函数，预览和结果一致 */
export function predictedColumnBox(next: RightPanelEntry, id: string, frame: PanelFrame, width: number): DropRect | null {
  const groups = panelGroups(next)
  const rights = rightGroupCount(groups)
  const at = groups.findIndex((group) => group.surfaces.some((surface) => surface.id === id))
  if (at < 0 || at >= rights || width <= 0) return null
  const shown = groups.slice(0, rights)
  const total = shown.reduce((sum, group) => sum + group.size, 0) || 1
  const before = shown.slice(0, at).reduce((sum, group) => sum + group.size, 0)
  return {
    left: frame.right - width + (width * before) / total + INSET_PX,
    top: frame.top + INSET_PX,
    width: Math.max(0, (width * groups[at].size) / total - 2 * INSET_PX),
    height: Math.max(0, frame.height - 2 * INSET_PX)
  }
}

const inset = (rect: DropRect): DropRect => ({
  left: rect.left + INSET_PX,
  top: rect.top + INSET_PX,
  width: Math.max(0, rect.width - 2 * INSET_PX),
  height: Math.max(0, rect.height - 2 * INSET_PX)
})

/** sizes.left、sizes.right 取放下后的目标布局（panelLayout），预览与放下结果同宽；下磁贴高度不归布局函数管，仍按对话区一半封顶 */
export function predictedDockBox(layout: PanelDropLayout, drop: PanelTabDrop, sizes: { left: number; bottom: number; right: number }): DropRect | null {
  const chat = layout.chat
  if (drop.kind === 'dock' && drop.side === 'left') {
    if (layout.left) return inset(layout.left)
    if (!chat || sizes.left <= 0) return null
    return inset({ left: chat.left, top: chat.top, width: Math.min(sizes.left, chat.width), height: chat.height })
  }
  if (drop.kind === 'dock' && drop.side === 'bottom') {
    if (layout.bottom) return inset(layout.bottom)
    if (!chat) return null
    const height = Math.min(sizes.bottom, chat.height * DOCK_PREVIEW_SHARE)
    return inset({ left: chat.left, top: chat.top + chat.height - height, width: chat.width, height })
  }
  if (drop.kind === 'right' && layout.columns.length) {
    const first = layout.columns[0]
    const last = layout.columns[layout.columns.length - 1]
    return inset({ left: first.left, top: first.top, width: last.left + last.width - first.left, height: first.height })
  }
  if (drop.kind === 'right' && chat) {
    if (sizes.right <= 0) return null
    const width = Math.min(sizes.right, chat.width)
    return inset({ left: chat.left + chat.width - width, top: chat.top, width, height: chat.height })
  }
  return null
}

const toRect = (rect: DOMRect): DropRect => ({ left: rect.left, top: rect.top, width: rect.width, height: rect.height })
const rectOf = (root: ParentNode, selector: string): DropRect | null => {
  const el = root.querySelector<HTMLElement>(selector)
  return el ? toRect(el.getBoundingClientRect()) : null
}

/** 拖的是哪一块右栏：整窗那一块，或分屏里某一格自己的 */
export interface PanelDragHost {
  root: () => ParentNode
  chat: string
  entry: () => RightPanelEntry
  actions: () => PanelActions
  dockBottom: () => number
}

export function panelDragHost(pane: PanelPane | null): PanelDragHost {
  return {
    root: () => pane?.root.current ?? document,
    chat: pane ? '.v3-pane-lane' : '.v3-body',
    entry: () => (pane ? panelEntryOf(pane.key) : currentPanelEntry()),
    actions: () => (pane ? panelActionsFor(pane.key) : useRightPanel.getState()),
    dockBottom: () => panelSizesOf(useRightPanel.getState(), pane?.key ?? null).dockBottom
  }
}

export interface PanelTabSeed {
  surface: RightPanelSurface
  near: string
}

export function seededPanelEntry(entry: RightPanelEntry, seed?: PanelTabSeed): RightPanelEntry {
  return seed ? insertSurfaceNear(entry, seed.surface, seed.near) : entry
}

export type PanelFit = (entry: RightPanelEntry) => PanelLayout

/** 放下后会让右栏放不下、被迫改成 sheet 的落点不提供 */
export function dropFits(fit: PanelFit, before: RightPanelEntry, next: RightPanelEntry): boolean {
  return fit(before).mode === 'sheet' || fit(next).mode === 'inline'
}

export function startPanelTabDrag(start: DragStart, id: string, label: string, fit: PanelFit, text: PanelTabDragText, host: PanelDragHost, seed?: PanelTabSeed): void {
  let release: (() => void) | null = null
  const panelEntry = (): RightPanelEntry => seededPanelEntry(host.entry(), seed)
  trackPointerDrag(start, () => {
    const root = host.root()
    const columnsEl = root.querySelector<HTMLElement>('.rp-columns')
    const columnEls = [...root.querySelectorAll<HTMLElement>('.rp-columns > .rp-column')]
    const entry = panelEntry()
    const groups = panelGroups(entry)
    const rights = rightGroupCount(groups)
    const columns = columnsEl && columnEls.length === rights ? columnEls.map((el) => toRect(el.getBoundingClientRect())) : []
    const layout: PanelDropLayout = {
      columns,
      chat: rectOf(root, host.chat),
      left: rectOf(root, '[data-testid="rp-dock-left"]'),
      bottom: rectOf(root, '[data-testid="rp-dock-bottom"]')
    }
    if (!layout.columns.length && !layout.chat) return null
    const source = groups.findIndex((group) => group.surfaces.some((surface) => surface.id === id))
    const headEl = source >= 0 && source < columnEls.length ? columnEls[source].querySelector<HTMLElement>('.rp-column-head') : null
    const sourceHead = headEl ? toRect(headEl.getBoundingClientRect()) : null
    const box = columnsEl?.getBoundingClientRect()
    const frame: PanelFrame | null = box ? { right: box.right, top: box.top, height: box.height } : null
    const dockBottom = host.dockBottom()
    release = useStore.getState().acquireOverlayBlocker(OVERLAY_TOKEN)
    let target: PanelTabDrop | null = null
    const badgeFor = (drop: PanelTabDrop): DropBadge | null => {
      const next = droppedEntry(entry, id, drop)
      if (next === entry || !dropFits(fit, entry, next)) return null
      if (drop.kind === 'dock' || drop.kind === 'right') {
        const after = fit(next)
        const rect = predictedDockBox(layout, drop, { left: after.left, bottom: dockBottom, right: after.right })
        if (!rect) return null
        return { box: rect, label: 'split', hint: false, text: drop.kind === 'right' ? text.toRightPanel : drop.side === 'left' ? text.toDockLeft : text.toDockBottom }
      }
      const rect = frame ? predictedColumnBox(next, id, frame, fit(next).right) : null
      if (!rect) return null
      return {
        box: rect,
        label: drop.kind === 'group' ? 'move' : 'split',
        hint: false,
        text: drop.kind === 'group' ? text.moveHere : drop.kind === 'edge' && drop.side === 'left' ? text.splitLeft : text.splitRight
      }
    }
    return {
      source: `rp-tab:${id}`,
      ghost: labelGhost(label),
      hover: ({ x, y }) => {
        const zone = panelDropZone(layout, x, y, source, sourceHead)
        const badge = zone ? badgeFor(zone) : null
        const next = badge ? zone : null
        if (samePanelTabDrop(next, target)) return
        target = next
        setSplitBadge(badge)
      },
      drop: () => {
        if (!target) return
        const before = panelEntry()
        if (droppedEntry(before, id, target) === before) return
        const panel = host.actions()
        if (seed) panel.insertNear(seed.surface, seed.near)
        if (target.kind === 'dock') panel.moveToDock(id, target.side)
        else if (target.kind === 'right') panel.moveToRight(id)
        else if (target.kind === 'split') panel.split(id)
        else if (target.kind === 'group') panel.moveToGroup(id, target.index)
        else panel.moveToGroup(id, target.side === 'left' ? -1 : panelGroups(host.entry()).length)
      },
      end: () => {
        setSplitBadge(null)
        release?.()
        release = null
      }
    }
  })
}
