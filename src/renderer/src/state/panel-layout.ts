import { DOCK_LEFT_MIN, PANEL_WIDTH_MAX_FRACTION, PANEL_WIDTH_MIN, panelGroups, panelRoom, rightGroupCount, type RightPanelEntry } from './right-panel'

export const CHAT_MIN_WIDTH_PX = 420
/** 有左磁贴时聊天夹在两块面板之间，需要比单侧时更宽才可读 */
export const CHAT_MIN_WITH_LEFT_PX = 480
export const PANEL_OVERLAY_GUTTER_PX = 120

export interface PanelLayoutInput {
  /** 行宽：窗口宽减去占位的侧栏 */
  row: number
  viewport: number
  open: boolean
  /** 右侧分组数；打开但为 0 时显示启动器，按一列算 */
  rightColumns: number
  left: boolean
  bottom: boolean
  /** 右栏、左磁贴的保存宽度 */
  width: number
  leftWidth: number
}

export interface PanelLayout {
  mode: 'inline' | 'sheet'
  /** 并排所需的最小行宽；侧栏让位也用它判断 */
  need: number
  chatMin: number
  /** 左磁贴实际宽，0 表示不显示 */
  left: number
  leftMax: number
  bottom: boolean
  /** 右栏实际占宽，sheet 时为 0；未打开时给出打开后的宽度，收起动画沿用它不跳变 */
  right: number
  rightMin: number
  /** 不覆盖聊天时右栏的最大宽；超过它只可能来自用户主动拖宽（覆盖式，允许） */
  rightDock: number
  /** 用户拖宽的上限 */
  room: number
}

const clamp = (value: number, min: number, max: number): number => Math.round(Math.min(max, Math.max(min, Number.isFinite(value) ? value : min)))

/**
 * 右栏、左右磁贴与聊天列的唯一宽度分配：先预留聊天最小宽和左磁贴最小宽，
 * 再让右栏（含多列的强制最小宽）取剩余，最后左磁贴取右栏剩下的。放不下就整体改为 sheet，
 * sheet 时磁贴不在行内显示。
 */
export function panelLayout(input: PanelLayoutInput): PanelLayout {
  const { row, viewport, open, left: hasLeft, bottom: hasBottom } = input
  const chatMin = hasLeft ? CHAT_MIN_WITH_LEFT_PX : CHAT_MIN_WIDTH_PX
  const leftMin = hasLeft ? DOCK_LEFT_MIN : 0
  const rightMin = PANEL_WIDTH_MIN * Math.max(1, input.rightColumns)
  // 什么都没开时沿用打开一列右栏的门槛，关面板的退场过程中模式不跳变
  const need = !open && !hasLeft && !hasBottom ? CHAT_MIN_WIDTH_PX + PANEL_WIDTH_MIN : chatMin + leftMin + (open ? rightMin : 0)
  const mode = row > 0 && row < need ? 'sheet' : 'inline'
  if (mode === 'sheet') {
    return { mode, need, chatMin, left: 0, leftMax: 0, bottom: false, right: 0, rightMin: PANEL_WIDTH_MIN, rightDock: 0, room: panelRoom(viewport, row, PANEL_OVERLAY_GUTTER_PX) }
  }
  const rightCap = Math.max(rightMin, Math.min(row - chatMin - leftMin, Math.floor(viewport * PANEL_WIDTH_MAX_FRACTION)))
  const right = clamp(input.width, rightMin, rightCap)
  const leftMax = hasLeft ? row - chatMin - (open ? right : 0) : 0
  const left = hasLeft ? clamp(input.leftWidth, leftMin, leftMax) : 0
  const rightDock = Math.max(right, row - chatMin - left)
  const room = Math.max(rightMin, Math.min(Math.floor(viewport * PANEL_WIDTH_MAX_FRACTION), row - left - PANEL_OVERLAY_GUTTER_PX))
  return { mode, need, chatMin, left, leftMax, bottom: hasBottom, right, rightMin, rightDock, room }
}

/**
 * 右栏退场沿用打开时的布局快照；当前行宽放不下快照里的磁贴和右栏（聊天列会小于最小宽），
 * 或左、下磁贴已经增删时，快照作废，退场当帧结束、按当前状态重算
 */
export function panelExitFits(snapshot: PanelLayout, row: number, tiles: { left: boolean; bottom: boolean }): boolean {
  if (snapshot.mode !== 'inline' || snapshot.left > 0 !== tiles.left || snapshot.bottom !== tiles.bottom) return false
  return row - snapshot.left - snapshot.right >= snapshot.chatMin
}

export interface PanelSpace {
  row: number
  viewport: number
}

export function panelLayoutOf(entry: RightPanelEntry, open: boolean, space: PanelSpace, sizes: { width: number; leftWidth: number }): PanelLayout {
  const groups = panelGroups(entry)
  return panelLayout({
    ...space,
    open,
    rightColumns: rightGroupCount(groups),
    left: groups.some((group) => group.side === 'left'),
    bottom: groups.some((group) => group.side === 'bottom'),
    width: sizes.width,
    leftWidth: sizes.leftWidth
  })
}
