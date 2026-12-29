import { CONTRAST_DEFAULT, CONTRAST_MAX, FONT_STACKS, fontStackFromList, resolveUiDensity, sanitizeContrast, sanitizeDarkStyle, sanitizeFontName, sanitizeGlassOpacity, sanitizePanelMotion, sanitizeSessionBarOpacity, sanitizeStreamWidth, sanitizeWindowGlass, sanitizeWindowGlassOpacity, WINDOW_GLASS_DEFAULT } from '../../../shared/appearance'
import tokens from '../design/tokens.json'
import { APPEARANCE_EVENT } from './appearance'
import { setAppReducedMotion } from './reduced-motion'
import { getCodeFontFile, loadSavedCodeFont, subscribeCodeFontFile } from './code-font-file'

export interface AppearanceV3Settings {
  density?: string
  fontSizeUi?: number
  streamWidth?: number
  fontUi?: string
  fontUiCustom?: string
  fontCode?: string
  fontCodeCustom?: string
  reduceMotion?: boolean
  scrollbars?: string
  glassOpacity?: number
  sessionBarOpacity?: number
  windowGlass?: string
  windowGlassOpacity?: number
  contrast?: number
  panelMotionMs?: number
  darkStyle?: string
}

type ColorName = keyof typeof tokens.color
const OLED_COLORS: Partial<Record<ColorName, string>> = tokens.colorOled

export type CodeFontChoice = 'mono' | 'maple' | 'custom'

const OVERRIDE_VARS = ['--font-ui', '--font-mono', '--size-chat', '--glass-opacity', '--sessionbar-bg', '--window-glass', '--panel-dur', '--line', '--line2', '--fg2', '--fg3'] as const
const LINE_TOKENS = ['line', 'line2'] as const
const TEXT_TOKENS = ['fg2', 'fg3'] as const

let mapleRequested: Promise<unknown> | null = null
let serifRequested: Promise<unknown> | null = null

function loadMaple(): Promise<unknown> {
  mapleRequested ??= import('@mogeko/maple-mono-cn/dist/font/result.css').catch(() => {
    mapleRequested = null
  })
  return mapleRequested
}

export function loadSerif(): Promise<unknown> {
  serifRequested ??= import('../design/fonts-serif').catch(() => {
    serifRequested = null
  })
  return serifRequested
}

export function codeFontChoice(preset: string | undefined): CodeFontChoice {
  return preset === 'maple' || preset === 'custom' ? preset : 'mono'
}

function uiFontStack(s: AppearanceV3Settings, base: string): string | null {
  if (s.fontUi === 'serif') return FONT_STACKS.serif
  if (s.fontUi === 'maple') return FONT_STACKS.maple
  if (s.fontUi === 'custom') return fontStackFromList(s.fontUiCustom, base)
  return null
}

function codeFontStack(s: AppearanceV3Settings, base: string): string | null {
  const choice = codeFontChoice(s.fontCode)
  if (choice === 'maple') return FONT_STACKS.maple
  if (choice === 'custom') {
    const name = getCodeFontFile()?.face.family ?? sanitizeFontName(s.fontCodeCustom)
    return name ? `"${name}", ${base}` : null
  }
  return null
}

function darkValue(name: ColorName, oled: boolean): string {
  return (oled ? OLED_COLORS[name] : undefined) ?? (tokens.color[name] as unknown as [string, string])[1]
}

function overrides(s: AppearanceV3Settings, base: (name: string) => string): Record<string, string> {
  const oled = sanitizeDarkStyle(s.darkStyle) === 'oled'
  const out: Record<string, string> = {}
  const ui = uiFontStack(s, base('--font-ui') || tokens.font.ui)
  if (ui) out['--font-ui'] = ui
  const code = codeFontStack(s, base('--font-mono') || tokens.font.mono)
  if (code) out['--font-mono'] = code
  const width = sanitizeStreamWidth(s.streamWidth)
  if (width !== undefined) out['--size-chat'] = `${width}px`
  const glass = sanitizeGlassOpacity(s.glassOpacity)
  if (glass !== undefined && !reducedTransparency()) out['--glass-opacity'] = `${glass}%`
  const sessionBar = sanitizeSessionBarOpacity(s.sessionBarOpacity)
  if (sessionBar !== undefined) out['--sessionbar-bg'] = sessionBarBackground(sessionBar, oled)
  const windowGlass = sanitizeWindowGlassOpacity(s.windowGlassOpacity)
  if (windowGlass !== undefined) out['--window-glass'] = `${windowGlass}%`
  const panel = sanitizePanelMotion(s.panelMotionMs)
  if (panel !== undefined) out['--panel-dur'] = `${panel}ms`
  Object.assign(out, contrastOverrides(sanitizeContrast(s.contrast), oled))
  return out
}

function sessionBarBackground(percent: number, oled: boolean): string {
  const light = tokens.color['sessionbar-bg'][0]
  const dark = darkValue('sessionbar-bg', oled)
  const alpha = (rgba: string): string => rgba.replace(/,\s*[\d.]+\)$/, `,${percent / 100})`)
  return `light-dark(${alpha(light)}, ${alpha(dark)})`
}

function reducedTransparency(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-transparency: reduce)').matches
}

function contrastOverrides(contrast: number | undefined, oled: boolean): Record<string, string> {
  if (contrast === undefined) return {}
  const themed = (name: ColorName): string => `light-dark(${tokens.color[name][0]}, ${darkValue(name, oled)})`
  const shift = (contrast - CONTRAST_DEFAULT) / (CONTRAST_MAX - CONTRAST_DEFAULT)
  const out: Record<string, string> = {}
  for (const name of LINE_TOKENS) {
    out[`--${name}`] = shift > 0
      ? `color-mix(in srgb, ${themed(name)}, var(--fg) ${Math.round(shift * 30)}%)`
      : `color-mix(in srgb, ${themed(name)}, transparent ${Math.round(-shift * 60)}%)`
  }
  for (const name of TEXT_TOKENS) {
    out[`--${name}`] = shift > 0
      ? `color-mix(in srgb, ${themed(name)}, var(--fg) ${Math.round(shift * 45)}%)`
      : `color-mix(in srgb, ${themed(name)}, var(--bg) ${Math.round(-shift * 35)}%)`
  }
  return out
}

let appliedKey: string | null = null
let appliedOverrides: Record<string, string> = {}
let lastAppearance: { root: HTMLElement; settings: AppearanceV3Settings } | undefined
subscribeCodeFontFile(() => {
  if (lastAppearance?.settings.fontCode === 'custom') applyAppearanceV3(lastAppearance.root, lastAppearance.settings)
})
const baseValues = new Map<string, string>()

function baseValue(root: HTMLElement, name: string): string {
  const known = baseValues.get(name)
  if (known !== undefined) return known
  const inline = root.style.getPropertyValue(name)
  if (inline) root.style.removeProperty(name)
  const value = getComputedStyle(root).getPropertyValue(name).trim()
  if (inline) root.style.setProperty(name, inline)
  if (value) baseValues.set(name, value)
  return value
}

export function applyAppearanceV3(root: HTMLElement, s: AppearanceV3Settings): void {
  lastAppearance = { root, settings: s }
  if (s.fontCode === 'custom') void loadSavedCodeFont()
  const density = resolveUiDensity(s.density, s.fontSizeUi)
  if (root.dataset.density !== density) root.dataset.density = density
  setAppReducedMotion(root, s.reduceMotion === true)
  if (s.scrollbars === 'always') root.dataset.scrollbars = 'always'
  else delete root.dataset.scrollbars
  try { localStorage.setItem('yan.reduceMotion', String(s.reduceMotion === true)) } catch {}
  const glass = sanitizeWindowGlass(s.windowGlass) ?? WINDOW_GLASS_DEFAULT
  if (root.dataset.glass !== glass) root.dataset.glass = glass
  const dark = sanitizeDarkStyle(s.darkStyle) ?? 'gray'
  if (root.dataset.dark !== dark) {
    root.dataset.dark = dark
    try {
      localStorage.setItem('yan.dark', dark)
    } catch {
    }
  }
  const next = overrides(s, (name) => baseValue(root, name))
  for (const name of OVERRIDE_VARS) {
    const value = next[name]
    if (value === undefined) {
      if (name in appliedOverrides || root.style.getPropertyValue(name)) root.style.removeProperty(name)
    } else if (appliedOverrides[name] !== value || root.style.getPropertyValue(name) !== value) root.style.setProperty(name, value)
  }
  appliedOverrides = next
  if (s.fontUi === 'maple' || codeFontChoice(s.fontCode) === 'maple') void loadMaple()
  if (s.fontUi === 'serif') void loadSerif()
  const key = JSON.stringify([density, glass, dark, next])
  if (key === appliedKey) return
  appliedKey = key
  window.dispatchEvent(new Event(APPEARANCE_EVENT))
}
