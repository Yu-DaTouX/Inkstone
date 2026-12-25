import { BrowserWindow } from 'electron'

export const FONTS_READY_SCRIPT = '(document.fonts ? document.fonts.ready.then(() => true) : Promise.resolve(true))'

export function createOffscreenWindow(options: {
  width: number
  height: number
  frameRate?: number
  consoleLimit?: number
  consoleMaxChars?: number
}): { win: BrowserWindow; consoleErrors: string[] } {
  const win = new BrowserWindow({
    show: false,
    width: options.width,
    height: options.height,
    useContentSize: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      offscreen: true
    }
  })
  if (options.frameRate !== undefined) win.webContents.setFrameRate(options.frameRate)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  const consoleErrors: string[] = []
  const limit = options.consoleLimit ?? 20
  const maxChars = options.consoleMaxChars ?? 300
  win.webContents.on('console-message', (details) => {
    const level = (details as unknown as { level?: string | number }).level
    if ((level === 'error' || level === 3) && consoleErrors.length < limit) {
      consoleErrors.push(String((details as unknown as { message?: string })?.message ?? '').slice(0, maxChars))
    }
  })
  return { win, consoleErrors }
}

export function applyEmulatedViewport(win: BrowserWindow, size: { width: number; height: number; zoom: number }): void {
  win.setContentSize(size.width, size.height)
  win.webContents.enableDeviceEmulation({
    screenPosition: 'desktop',
    screenSize: { width: size.width, height: size.height },
    viewPosition: { x: 0, y: 0 },
    viewSize: { width: size.width, height: size.height },
    deviceScaleFactor: 1,
    scale: 1
  })
  win.webContents.setZoomFactor(size.zoom)
}
