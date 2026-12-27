import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserWindow, Rectangle } from 'electron'
import { YAN_DIR } from './paths'
import { atomicWriteFile, atomicWriteFileSync } from './atomic-write'

export interface SavedWindowState {
  x: number
  y: number
  width: number
  height: number
  maximized: boolean
}

export const WINDOW_MIN_WIDTH = 400
export const WINDOW_MIN_HEIGHT = 600
const FIRST_FRACTION = 0.9
// Keeps the first window reasonable on 4K screens at 100% scaling.
const FIRST_MAX = { width: 1600, height: 1000 }
// Less than this much on any screen means the monitor it lived on is gone.
const MIN_VISIBLE = 120
const SAVE_DELAY_MS = 400

const stateFile = (): string => join(YAN_DIR, 'window-state.json')

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

export function parseWindowState(raw: unknown): SavedWindowState | null {
  if (!raw || typeof raw !== 'object') return null
  const { x, y, width, height, maximized } = raw as Record<string, unknown>
  if (![x, y, width, height].every(finite) || (width as number) <= 0 || (height as number) <= 0) return null
  return { x: Math.round(x as number), y: Math.round(y as number), width: Math.round(width as number), height: Math.round(height as number), maximized: maximized === true }
}

function overlap(a: Rectangle, b: Rectangle): { width: number; height: number } {
  return {
    width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)),
    height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
  }
}

function centered(area: Rectangle, width: number, height: number): Rectangle {
  return { x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + (area.height - height) / 2), width, height }
}

function fitSize(value: number, room: number, min: number): number {
  return Math.max(Math.min(min, room), Math.min(value, room))
}

export function placeWindow(saved: SavedWindowState | null, areas: readonly Rectangle[], primary: Rectangle): { bounds: Rectangle; maximized: boolean } {
  if (!saved) {
    const width = fitSize(Math.min(Math.round(primary.width * FIRST_FRACTION), FIRST_MAX.width), primary.width, WINDOW_MIN_WIDTH)
    const height = fitSize(Math.min(Math.round(primary.height * FIRST_FRACTION), FIRST_MAX.height), primary.height, WINDOW_MIN_HEIGHT)
    return { bounds: centered(primary, width, height), maximized: false }
  }
  let home: Rectangle | null = null
  let best = 0
  for (const area of areas) {
    const seen = overlap(saved, area)
    const score = seen.width >= MIN_VISIBLE && seen.height >= MIN_VISIBLE ? seen.width * seen.height : 0
    if (score > best) {
      best = score
      home = area
    }
  }
  const area = home ?? primary
  const width = fitSize(saved.width, area.width, WINDOW_MIN_WIDTH)
  const height = fitSize(saved.height, area.height, WINDOW_MIN_HEIGHT)
  if (!home) return { bounds: centered(area, width, height), maximized: saved.maximized }
  const x = Math.min(Math.max(saved.x, area.x), area.x + area.width - width)
  const y = Math.min(Math.max(saved.y, area.y), area.y + area.height - height)
  return { bounds: { x, y, width, height }, maximized: saved.maximized }
}

export function readWindowState(): SavedWindowState | null {
  try {
    return parseWindowState(JSON.parse(readFileSync(stateFile(), 'utf8')))
  } catch {
    return null
  }
}

function snapshot(win: BrowserWindow): SavedWindowState | null {
  if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return null
  return { ...win.getNormalBounds(), maximized: win.isMaximized() }
}

export function trackWindowState(win: BrowserWindow): void {
  let timer: ReturnType<typeof setTimeout> | null = null
  let last = ''
  // 更新后留在托盘的窗口还没显示过，这时记下来会丢掉原来的最大化
  let shown = false
  win.on('show', () => { shown = true })
  const write = (sync: boolean): void => {
    shown ||= !win.isDestroyed() && win.isVisible()
    if (!shown) return
    const state = snapshot(win)
    if (!state) return
    const text = JSON.stringify(state)
    if (text === last) return
    last = text
    if (sync) {
      try { atomicWriteFileSync(stateFile(), text) } catch { }
    } else void atomicWriteFile(stateFile(), text).catch(() => undefined)
  }
  const schedule = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      write(false)
    }, SAVE_DELAY_MS)
  }
  win.on('resize', schedule)
  win.on('move', schedule)
  win.on('maximize', schedule)
  win.on('unmaximize', schedule)
  win.on('close', () => {
    if (timer) clearTimeout(timer)
    timer = null
    write(true)
  })
}
