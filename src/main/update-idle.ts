import { app, BrowserWindow } from 'electron'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteFile } from './atomic-write'

export type ResumedView = 'tray' | 'minimized' | 'inactive'

const RESUME_MAX_AGE_MS = 10 * 60 * 1000
const holds = new Set<symbol>()

// 不属于会话、但重启会打断的后台工作（如下载 Android 组件）；返回的函数用来放开
export function holdIdleUpdate(): () => void {
  const hold = Symbol()
  holds.add(hold)
  return () => { holds.delete(hold) }
}

export function idleUpdateHeld(): boolean {
  return holds.size > 0
}

const onScreen = (win: BrowserWindow): boolean => !win.isDestroyed() && win.isVisible() && !win.isMinimized()

export function createWindowAwayClock(now: () => number = Date.now): { note(): void; ms(): number | null } {
  let since: number | undefined
  const note = (): void => {
    if (BrowserWindow.getAllWindows().some(onScreen)) since = undefined
    else since ??= now()
  }
  return {
    note,
    ms: () => {
      note()
      return since === undefined ? null : now() - since
    }
  }
}

const inTray = new WeakSet<BrowserWindow>()

// Windows 上最小化的窗口 isVisible() 也是 false，和收进托盘只差有没有触发过 hide
export function trackTray(win: BrowserWindow): void {
  win.on('hide', () => { inTray.add(win) })
  win.on('show', () => { inTray.delete(win) })
}

export function resumedViewOf(win: BrowserWindow | null | undefined): ResumedView {
  if (!win || win.isDestroyed() || inTray.has(win)) return 'tray'
  if (win.isMinimized()) return 'minimized'
  if (!win.isVisible()) return 'tray'
  // 开着但没在用的窗口，重开后停在任务栏：直接显示会盖住用户正在看的全屏内容
  return win.isFocused() ? 'inactive' : 'minimized'
}

const resumeFile = (): string => join(app.getPath('userData'), 'update-resume.json')

export async function writeUpdateResume(view: ResumedView): Promise<void> {
  await atomicWriteFile(resumeFile(), JSON.stringify({ view, at: Date.now() }))
}

export function clearUpdateResume(): void {
  try { rmSync(resumeFile(), { force: true }) } catch {}
}

// 只有安装器带 --updated 重开时才照旧收起；用户自己点开的一定要显示
export function takeUpdateResume(argv: readonly string[], now = Date.now()): ResumedView | null {
  let raw: string
  try { raw = readFileSync(resumeFile(), 'utf8') } catch { return null }
  clearUpdateResume()
  if (!argv.includes('--updated')) return null
  try {
    const saved = JSON.parse(raw) as { view?: unknown; at?: unknown } | null
    if (typeof saved?.at !== 'number' || now - saved.at > RESUME_MAX_AGE_MS || now < saved.at) return null
    return saved.view === 'tray' || saved.view === 'minimized' || saved.view === 'inactive' ? saved.view : null
  } catch {
    return null
  }
}

export function showResumedWindow(win: BrowserWindow, view: ResumedView, maximized: boolean): void {
  // 更新期间用户已经自己点开了
  if (onScreen(win)) {
    if (maximized) win.maximize()
    return
  }
  if (view === 'inactive') {
    win.showInactive()
    // Windows 上 maximize 会抢焦点，等用户点到窗口再最大化
    if (maximized) win.once('focus', () => { if (!win.isDestroyed()) win.maximize() })
    return
  }
  if (maximized) {
    const maximize = (): void => { if (!win.isDestroyed()) win.maximize() }
    if (view === 'tray') win.once('show', maximize)
    else win.once('restore', maximize)
  }
  if (view === 'minimized') win.minimize()
}
