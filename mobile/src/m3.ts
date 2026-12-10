import { useSyncExternalStore } from 'react'
import { AppState, NativeModules } from 'react-native'

export type Tones = ReadonlyArray<readonly [tone: number, hex: string]>
export type TonalPalettes = { primary: Tones; secondary: Tones; tertiary: Tones; neutral: Tones; neutralVariant: Tones }

export interface M3Scheme {
  primary: string
  onPrimary: string
  primaryContainer: string
  onPrimaryContainer: string
  secondary: string
  onSecondary: string
  secondaryContainer: string
  onSecondaryContainer: string
  tertiary: string
  onTertiary: string
  tertiaryContainer: string
  onTertiaryContainer: string
  error: string
  onError: string
  errorContainer: string
  onErrorContainer: string
  surface: string
  surfaceDim: string
  surfaceContainerLowest: string
  surfaceContainerLow: string
  surfaceContainer: string
  surfaceContainerHigh: string
  surfaceContainerHighest: string
  onSurface: string
  onSurfaceVariant: string
  outline: string
  outlineVariant: string
  inverseSurface: string
  inverseOnSurface: string
  inversePrimary: string
  scrim: string
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1, 7), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

const lin = (c: number) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
const gam = (v: number) => Math.round(255 * Math.min(1, Math.max(0, v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)))
const WHITE = [0.95047, 1, 1.08883] as const
const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116)
const fInv = (t: number) => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27))

function toLab(hex: string): [number, number, number] {
  const [r, g, b] = hexToRgb(hex).map(lin)
  const x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / WHITE[0]
  const y = (0.2126 * r + 0.7152 * g + 0.0722 * b) / WHITE[1]
  const z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / WHITE[2]
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))]
}

function fromLab([l, a, bb]: [number, number, number]): string {
  const fy = (l + 16) / 116
  const x = fInv(fy + a / 500) * WHITE[0]
  const y = fInv(fy) * WHITE[1]
  const z = fInv(fy - bb / 200) * WHITE[2]
  const r = gam(3.2406 * x - 1.5372 * y - 0.4986 * z)
  const g = gam(-0.9689 * x + 1.8758 * y + 0.0415 * z)
  const b = gam(0.0557 * x - 0.204 * y + 1.057 * z)
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1).toUpperCase()}`
}

/** M3 tone is CIELAB L*, so tones missing from the palette (surface containers 4/6/12/17/22/24…) are interpolated in Lab between the nearest known tones. */
export function tone(palette: Tones, target: number): string {
  const sorted = [...palette].sort((a, b) => a[0] - b[0])
  const exact = sorted.find(([t]) => t === target)
  if (exact) return exact[1]
  const upper = sorted.findIndex(([t]) => t > target)
  if (upper <= 0) return sorted[upper === 0 ? 0 : sorted.length - 1][1]
  const [t0, c0] = sorted[upper - 1]
  const [t1, c1] = sorted[upper]
  const k = (target - t0) / (t1 - t0)
  const a = toLab(c0)
  const b = toLab(c1)
  return fromLab([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k])
}

const ERROR: Tones = [[0, '#000000'], [10, '#410E0B'], [20, '#601410'], [30, '#8C1D18'], [40, '#B3261E'], [80, '#F2B8B5'], [90, '#F9DEDC'], [100, '#FFFFFF']]

export function buildScheme(p: TonalPalettes, mode: 'light' | 'dark'): M3Scheme {
  const L = mode === 'light'
  const t = (palette: Tones, light: number, dark: number) => tone(palette, L ? light : dark)
  return {
    primary: t(p.primary, 40, 80),
    onPrimary: t(p.primary, 100, 20),
    primaryContainer: t(p.primary, 90, 30),
    onPrimaryContainer: t(p.primary, 10, 90),
    secondary: t(p.secondary, 40, 80),
    onSecondary: t(p.secondary, 100, 20),
    secondaryContainer: t(p.secondary, 90, 30),
    onSecondaryContainer: t(p.secondary, 10, 90),
    tertiary: t(p.tertiary, 40, 80),
    onTertiary: t(p.tertiary, 100, 20),
    tertiaryContainer: t(p.tertiary, 90, 30),
    onTertiaryContainer: t(p.tertiary, 10, 90),
    error: t(ERROR, 40, 80),
    onError: t(ERROR, 100, 20),
    errorContainer: t(ERROR, 90, 30),
    onErrorContainer: t(ERROR, 10, 90),
    surface: t(p.neutral, 98, 6),
    surfaceDim: t(p.neutral, 87, 6),
    surfaceContainerLowest: t(p.neutral, 100, 4),
    surfaceContainerLow: t(p.neutral, 96, 10),
    surfaceContainer: t(p.neutral, 94, 12),
    surfaceContainerHigh: t(p.neutral, 92, 17),
    surfaceContainerHighest: t(p.neutral, 90, 22),
    onSurface: t(p.neutral, 10, 90),
    onSurfaceVariant: t(p.neutralVariant, 30, 80),
    outline: t(p.neutralVariant, 50, 60),
    outlineVariant: t(p.neutralVariant, 80, 30),
    inverseSurface: t(p.neutral, 20, 90),
    inverseOnSurface: t(p.neutral, 95, 20),
    inversePrimary: t(p.primary, 80, 40),
    scrim: '#000000'
  }
}

/** Brand fallback for Android < 12: tonal-spot palettes from seed #2462A8 (generated with material-color-utilities). */
const BRAND_TONES = [0, 4, 6, 10, 12, 17, 20, 22, 24, 30, 40, 50, 60, 70, 80, 87, 90, 92, 94, 95, 96, 98, 99, 100]
const zipTones = (hexes: string[]): Tones => hexes.map((hex, index) => [BRAND_TONES[index], hex] as const)
export const BRAND_PALETTES: TonalPalettes = {
  primary: zipTones(['#000000', '#000E23', '#00132C', '#001C3A', '#002041', '#002A53', '#00315E', '#083563', '#103A68', '#224876', '#3C6090', '#5678AA', '#7092C6', '#8AADE2', '#A6C8FF', '#C6DBFF', '#D4E3FF', '#DDE9FF', '#E7EEFF', '#EBF1FF', '#F0F3FF', '#F9F9FF', '#FDFCFF', '#FFFFFF']),
  secondary: zipTones(['#000000', '#040E1D', '#091423', '#111C2B', '#16202F', '#202A3A', '#273141', '#2B3545', '#2F3A4A', '#3D4758', '#545F71', '#6D788A', '#8791A5', '#A1ACC0', '#BCC7DC', '#D0DAF0', '#D8E3F8', '#DEE9FE', '#E7EEFF', '#EBF1FF', '#F0F3FF', '#F9F9FF', '#FDFCFF', '#FFFFFF']),
  tertiary: zipTones(['#000000', '#180621', '#1E0B27', '#271430', '#2B1834', '#36223F', '#3D2946', '#422D4A', '#47314F', '#553F5D', '#6E5676', '#876E90', '#A288AB', '#BEA2C6', '#DABDE2', '#EED0F6', '#F7D8FF', '#FAE0FF', '#FCE7FF', '#FDEBFF', '#FFEFFF', '#FFF7FB', '#FFFBFF', '#FFFFFF']),
  neutral: zipTones(['#000000', '#0C0E13', '#111318', '#191C20', '#1D2024', '#282A2F', '#2E3035', '#32353A', '#37393E', '#44474C', '#5C5E64', '#75777D', '#8F9096', '#AAABB1', '#C5C6CC', '#D9DAE0', '#E1E2E9', '#E7E8EE', '#EDEDF4', '#F0F0F7', '#F3F3FA', '#F9F9FF', '#FDFCFF', '#FFFFFF']),
  neutralVariant: zipTones(['#000000', '#0A0E15', '#10141A', '#181C22', '#1C2026', '#262A31', '#2D3138', '#31353C', '#363940', '#43474E', '#5B5E66', '#74777F', '#8D9199', '#A8ABB4', '#C3C6CF', '#D7DAE3', '#E0E2EC', '#E5E8F1', '#EBEEF7', '#EEF0FA', '#F1F3FD', '#F9F9FF', '#FDFCFF', '#FFFFFF'])
}

/** Android system shades 0,10,50,100…1000 are M3 tones 100,99,95,90…0. */
const SYSTEM_TONES = [100, 99, 95, 90, 80, 70, 60, 50, 40, 30, 20, 10, 0]
type NativePalettes = Record<'accent1' | 'accent2' | 'accent3' | 'neutral1' | 'neutral2', string[]>

export function palettesFromSystem(native: NativePalettes | null | undefined): TonalPalettes | null {
  if (!native) return null
  const zip = (hexes?: string[]): Tones | null => hexes?.length === SYSTEM_TONES.length && hexes.every((hex) => /^#[0-9A-F]{6}$/i.test(hex)) ? hexes.map((hex, index) => [SYSTEM_TONES[index], hex] as const) : null
  const primary = zip(native.accent1), secondary = zip(native.accent2), tertiary = zip(native.accent3), neutral = zip(native.neutral1), neutralVariant = zip(native.neutral2)
  return primary && secondary && tertiary && neutral && neutralVariant ? { primary, secondary, tertiary, neutral, neutralVariant } : null
}

const native = NativeModules.InkstoneDynamicColor as { palettes?: NativePalettes | null; get?(): Promise<NativePalettes | null> } | undefined
let current: TonalPalettes = palettesFromSystem(native?.palettes) ?? BRAND_PALETTES
const listeners = new Set<() => void>()
let watching = false

function watch() {
  if (watching || !native?.get) return
  watching = true
  // Wallpaper changes while backgrounded do not always recreate the activity; re-read on resume.
  AppState.addEventListener('change', (state) => {
    if (state !== 'active') return
    void native.get?.().then((next) => {
      const palettes = palettesFromSystem(next)
      if (!palettes || JSON.stringify(palettes) === JSON.stringify(current)) return
      current = palettes
      listeners.forEach((listener) => listener())
    }).catch(() => undefined)
  })
}

export function useTonalPalettes(): TonalPalettes {
  return useSyncExternalStore((listener) => { watch(); listeners.add(listener); return () => listeners.delete(listener) }, () => current)
}
