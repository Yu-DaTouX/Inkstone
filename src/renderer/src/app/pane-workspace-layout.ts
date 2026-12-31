import { PANE_PANEL_WIDTH_MIN } from '../state/right-panel'
import { PANE_CHAT_MIN_WIDTH_PX } from '../state/panel-layout'
import { MESSAGE_MIN_WIDTH, TILES_WIDTH_MAX, TILES_WIDTH_MIN, clampTilesWidth, tilesWidthRoom } from './tiles-width'

/** 会话栏左右各留 12px */
export const PANE_BAR_GAP = 24

export interface PaneBarInput {
  /** 这一格里留给对话和会话栏的宽度，已去掉并排的右栏和左磁贴 */
  lane: number
  /** 用户在这一格里点过的开关；没点过就按默认 */
  on: boolean | undefined
  onByDefault: boolean
  width: number
}

export interface PaneBarLayout {
  on: boolean
  fits: boolean
  width: number
  max: number
}

/** 默认打开的会话栏不挤对话，对话要留够整窗时的最小宽；用户自己在这一格点开的，可以让对话再窄一点 */
export function paneBarLayout({ lane, on, onByDefault, width }: PaneBarInput): PaneBarLayout {
  const chatMin = on ? PANE_CHAT_MIN_WIDTH_PX : MESSAGE_MIN_WIDTH
  const room = tilesWidthRoom(lane, PANE_BAR_GAP, chatMin)
  return { on: on ?? onByDefault, fits: room >= TILES_WIDTH_MIN, width: clampTilesWidth(width, room), max: clampTilesWidth(TILES_WIDTH_MAX, room) }
}

export function defaultPanePanelWidth(row: number, sharedWidth: number): number {
  return Math.max(PANE_PANEL_WIDTH_MIN, Math.min(sharedWidth, Math.round(row / 2)))
}
