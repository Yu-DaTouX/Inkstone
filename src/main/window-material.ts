import { nativeTheme, type BrowserWindow } from 'electron'
import { release as osRelease } from 'node:os'

const WIN11_MATERIAL_MIN_BUILD = 22621
export const WINDOW_BACKGROUND = { dark: '#0f0f0f', oled: '#000000', light: '#fafafa' } as const

function windowsBuildNumber(): number {
  const build = Number(osRelease().split('.')[2])
  return Number.isFinite(build) ? build : 0
}

export function resolveWindowMaterial(): 'acrylic' | 'mica' | 'none' {
  if (process.platform !== 'win32') return 'none'
  const forced = process.env.YAN_WINDOW_MATERIAL
  if (forced === 'acrylic' || forced === 'mica' || forced === 'none') return forced
  return windowsBuildNumber() >= WIN11_MATERIAL_MIN_BUILD ? 'acrylic' : 'none'
}

export function glassUsesNativeMaterial(glass: string | undefined): boolean {
  return glass === 'side' || glass === 'full'
}

export function initialWindowBackground(theme: 'light' | 'dark' | undefined, darkStyle?: 'gray' | 'oled'): string {
  if (!theme) return WINDOW_BACKGROUND.dark
  return WINDOW_BACKGROUND[theme === 'dark' && darkStyle === 'oled' ? 'oled' : theme]
}

export class WindowMaterialController {
  private active = false

  init(glass: string | undefined): { supported: 'acrylic' | 'mica' | 'none'; active: boolean } {
    const supported = resolveWindowMaterial()
    this.active = supported !== 'none' && glassUsesNativeMaterial(glass)
    return { supported, active: this.active }
  }

  syncNativeThemeSource(
    win: BrowserWindow | null,
    theme: 'light' | 'dark',
    darkStyle?: 'gray' | 'oled',
    followSystem?: boolean
  ): void {
    // Following the system needs themeSource 'system', otherwise prefers-color-scheme in the renderer echoes our own choice.
    if (this.active) nativeTheme.themeSource = followSystem ? 'system' : theme
    else if (win && !win.isDestroyed()) win.setBackgroundColor(initialWindowBackground(theme, darkStyle))
  }

  syncWindowMaterial(
    win: BrowserWindow | null,
    glass: string | undefined,
    theme: 'light' | 'dark',
    darkStyle?: 'gray' | 'oled',
    followSystem?: boolean
  ): void {
    const supported = resolveWindowMaterial()
    const want = supported !== 'none' && glassUsesNativeMaterial(glass)
    if (win && !win.isDestroyed() && want !== this.active) {
      this.active = want
      try {
        win.setBackgroundMaterial(want ? supported : 'none')
      } catch {
        this.active = false
      }
    }
    this.syncNativeThemeSource(win, theme, darkStyle, followSystem)
  }
}
