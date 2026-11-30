export type FontUiPreset = 'maple' | 'sans' | 'serif' | 'custom'
export type FontCodePreset = 'maple' | 'mono' | 'custom'

const MAPLE = "'Maple Mono CN', ui-monospace, Consolas, monospace"
const SANS = "'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans CJK SC', 'Segoe UI', system-ui, sans-serif"
const SERIF = "'OpenSI Serif', 'LXGW WenKai', 'Source Han Serif SC', 'Noto Serif CJK SC', 'Noto Serif SC', 'Songti SC', SimSun, Georgia, 'Times New Roman', serif"
const MONO = "ui-monospace, 'Cascadia Mono', Consolas, 'SF Mono', Menlo, 'DejaVu Sans Mono', 'Liberation Mono', monospace"

export const FONT_STACKS = { maple: MAPLE, sans: SANS, serif: SERIF, mono: MONO } as const

export const FONT_UI_MIN = 11
export const FONT_UI_MAX = 16
export const FONT_UI_DEFAULT = 13

export const STREAM_WIDTH_MIN = 480
export const STREAM_WIDTH_MAX = 1440

export function sanitizeStreamWidth(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  return Math.round(Math.min(STREAM_WIDTH_MAX, Math.max(STREAM_WIDTH_MIN, value)))
}

export const COMPOSER_HEIGHT_MIN = 16
export const COMPOSER_HEIGHT_MAX = 1600

export function sanitizeComposerHeight(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  return Math.round(Math.min(COMPOSER_HEIGHT_MAX, Math.max(COMPOSER_HEIGHT_MIN, value)))
}

export function sanitizeFontName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const name = value.trim().replace(/\s+/g, ' ')
  return /^[\p{L}\p{N} ._-]{1,64}$/u.test(name) ? name : undefined
}

export const FONT_LIST_MAX = 4

export function sanitizeFontList(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const names: string[] = []
  for (const part of value.split(/[,，、]/)) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const name = sanitizeFontName(trimmed)
    if (!name) return undefined
    if (!names.some((known) => known.toLowerCase() === name.toLowerCase())) names.push(name)
  }
  if (names.length > FONT_LIST_MAX) return undefined
  return names.length ? names.join(', ') : undefined
}

export function fontStackFromList(value: unknown, base: string): string | null {
  const list = sanitizeFontList(value)
  if (!list) return null
  return `${list.split(', ').map((name) => `"${name}"`).join(', ')}, ${base}`
}

export function sanitizeFontUiPreset(value: unknown): Exclude<FontUiPreset, 'sans'> | undefined {
  return value === 'maple' || value === 'serif' || value === 'custom' ? value : undefined
}

export function sanitizeFontCodePreset(value: unknown): Exclude<FontCodePreset, 'mono'> | undefined {
  return value === 'maple' || value === 'custom' ? value : undefined
}

export function sanitizeFontSize(value: unknown, min: number, max: number, fallback: number): number | undefined {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n) || n <= 0) return undefined
  const v = Math.round(Math.min(max, Math.max(min, n)))
  return v === fallback ? undefined : v
}

export type UiDensity = 'compact' | 'comfortable'

const LEGACY_COMFORTABLE_FONT_SIZE = 14

export function resolveUiDensity(density: unknown, legacyFontSize?: unknown): UiDensity {
  if (density === 'comfortable') return 'comfortable'
  const size = typeof legacyFontSize === 'number' ? legacyFontSize : Number(legacyFontSize)
  return Number.isFinite(size) && size >= LEGACY_COMFORTABLE_FONT_SIZE ? 'comfortable' : 'compact'
}

export const GLASS_OPACITY_MIN = 30
export const GLASS_OPACITY_MAX = 100
export const GLASS_OPACITY_DEFAULT = 65

export type WindowGlass = 'side' | 'full' | 'off' | 'gradient'
export const WINDOW_GLASS_OPACITY_MIN = 40
export const WINDOW_GLASS_OPACITY_MAX = 95
export const WINDOW_GLASS_OPACITY_DEFAULT = 60

export const CONTRAST_MIN = 0
export const CONTRAST_MAX = 100
export const CONTRAST_DEFAULT = 50

export const PANEL_MOTION_MIN = 0
export const PANEL_MOTION_MAX = 600
export const PANEL_MOTION_DEFAULT = 300

function steppedNumber(value: unknown, min: number, max: number, fallback: number, step: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  const next = Math.round(Math.min(max, Math.max(min, value)) / step) * step
  return next === fallback ? undefined : next
}

export function sanitizeGlassOpacity(value: unknown): number | undefined {
  return steppedNumber(value, GLASS_OPACITY_MIN, GLASS_OPACITY_MAX, Number.NaN, 5)
}

export const SESSIONBAR_OPACITY_MIN = 0
export const SESSIONBAR_OPACITY_MAX = 100
export const SESSIONBAR_OPACITY_DEFAULT = { light: 55, dark: 60 } as const

export function sanitizeSessionBarOpacity(value: unknown): number | undefined {
  return steppedNumber(value, SESSIONBAR_OPACITY_MIN, SESSIONBAR_OPACITY_MAX, Number.NaN, 5)
}

export function sanitizeWindowGlass(value: unknown): WindowGlass | undefined {
  return value === 'full' || value === 'off' || value === 'gradient' ? value : undefined
}

export interface WindowGradient {
  from: string
  to: string
  spread: number
  brightness: number
  trail: boolean
}

export const WINDOW_GRADIENT_SPREAD_MIN = 0.6
export const WINDOW_GRADIENT_SPREAD_MAX = 1.6
export const WINDOW_GRADIENT_BRIGHTNESS_MIN = 0.8
export const WINDOW_GRADIENT_BRIGHTNESS_MAX = 1.6
export const WINDOW_GRADIENT_DEFAULT: Readonly<WindowGradient> = { from: '#008C8C', to: '#002FA7', spread: 1, brightness: 1.15, trail: true }

function hexColor(value: unknown, fallback: string): string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value.trim()) ? value.trim().toUpperCase() : fallback
}

function stepped(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.round(Math.min(max, Math.max(min, value)) * 20) / 20
}

export function resolveWindowGradient(value: unknown): WindowGradient {
  const d = WINDOW_GRADIENT_DEFAULT
  const v = value && typeof value === 'object' ? (value as Partial<Record<keyof WindowGradient, unknown>>) : {}
  return {
    from: hexColor(v.from, d.from),
    to: hexColor(v.to, d.to),
    spread: stepped(v.spread, WINDOW_GRADIENT_SPREAD_MIN, WINDOW_GRADIENT_SPREAD_MAX, d.spread),
    brightness: stepped(v.brightness, WINDOW_GRADIENT_BRIGHTNESS_MIN, WINDOW_GRADIENT_BRIGHTNESS_MAX, d.brightness),
    trail: v.trail === false ? false : d.trail
  }
}

export function sameWindowGradient(a: WindowGradient, b: Readonly<WindowGradient>): boolean {
  return a.from === b.from && a.to === b.to && a.spread === b.spread && a.brightness === b.brightness && a.trail === b.trail
}

export function sanitizeWindowGradient(value: unknown): WindowGradient | undefined {
  if (!value || typeof value !== 'object') return undefined
  const next = resolveWindowGradient(value)
  return sameWindowGradient(next, WINDOW_GRADIENT_DEFAULT) ? undefined : next
}

export function sanitizeWindowGlassOpacity(value: unknown): number | undefined {
  return steppedNumber(value, WINDOW_GLASS_OPACITY_MIN, WINDOW_GLASS_OPACITY_MAX, WINDOW_GLASS_OPACITY_DEFAULT, 5)
}

export function sanitizeContrast(value: unknown): number | undefined {
  return steppedNumber(value, CONTRAST_MIN, CONTRAST_MAX, CONTRAST_DEFAULT, 5)
}

export function sanitizePanelMotion(value: unknown): number | undefined {
  return steppedNumber(value, PANEL_MOTION_MIN, PANEL_MOTION_MAX, Number.NaN, 50)
}
