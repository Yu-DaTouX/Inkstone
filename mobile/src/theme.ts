import { useMemo } from 'react'
import { useColorScheme } from 'react-native'
import tokens from '../../src/renderer/src/design/tokens.json'
import { buildScheme, tone, useTonalPalettes, type M3Scheme, type TonalPalettes } from './m3'
import { AUTO_PROJECT_COLOR_COUNT, hashedProjectTone, projectMonogram } from '../../src/shared/project-monogram'

/** Legacy role names kept for existing components; each maps onto an M3 role in mapPalette. */
export interface Palette extends M3Scheme {
  bg0: string
  bg1: string
  bg2: string
  bg3: string
  bubble: string
  onBubble: string
  field: string
  sunken: string
  border: string
  borderSoft: string
  borderStr: string
  fg: string
  fgDim: string
  fgMute: string
  accent: string
  accentSoft: string
  onAccentSoft: string
  onAccent: string
  ink: string
  onInk: string
  ok: string
  online: string
  warn: string
  warnSoft: string
  err: string
  errSoft: string
  onFill: string
  add: string
  del: string
  press: string
  codeInline: string
}

/** M3 type scale (sp): label/body/title sizes used by the mobile app. */
export const type = {
  displaySmall: { fontSize: 36, lineHeight: 44 },
  headlineMedium: { fontSize: 28, lineHeight: 36 },
  headlineSmall: { fontSize: 24, lineHeight: 32 },
  titleLarge: { fontSize: 22, lineHeight: 28 },
  titleMedium: { fontSize: 16, lineHeight: 24, fontWeight: '500' },
  titleSmall: { fontSize: 14, lineHeight: 20, fontWeight: '500' },
  bodyLarge: { fontSize: 16, lineHeight: 24 },
  bodyMedium: { fontSize: 14, lineHeight: 20 },
  bodySmall: { fontSize: 12, lineHeight: 16 },
  labelLarge: { fontSize: 14, lineHeight: 20, fontWeight: '500' },
  labelMedium: { fontSize: 12, lineHeight: 16, fontWeight: '500' },
  labelSmall: { fontSize: 11, lineHeight: 16, fontWeight: '500' }
} as const

export const space = { 1: 4, 2: 8, 3: 12, 4: 16, 5: 24, 6: 32 } as const
/** M3 shape scale: extra-small 4, small 8, medium 12, large 16, extra-large 28. */
export const radius = { xs: 4, sm: 8, md: 12, lg: 16, bubble: 20, xl: 28, composer: 28, full: 999 } as const
export const font = { xs: 12, sm: 14, base: 14, body: 16, lg: 16, title: 22 } as const
export const weight = { regular: '400', medium: '500', strong: '500', bold: '700' } as const
export const lineHeight = { row: 24, body: 24 } as const
export const icon = { sm: 18, md: 24, lg: 24 } as const
export const touch = { min: 48, compact: 40 } as const
export const mono = 'monospace'

const statusColor = (name: keyof typeof tokens.color, mode: 'light' | 'dark') => tokens.color[name][mode === 'light' ? 0 : 1]

export function mapPalette(palettes: TonalPalettes, mode: 'light' | 'dark'): Palette {
  const m = buildScheme(palettes, mode)
  const light = mode === 'light'
  return {
    ...m,
    bg0: m.surface,
    bg1: m.surfaceContainerLow,
    bg2: m.surfaceContainerLow,
    bg3: m.surfaceContainerHigh,
    bubble: m.primaryContainer,
    onBubble: m.onPrimaryContainer,
    field: m.surfaceContainerHighest,
    sunken: m.surfaceContainerHigh,
    border: m.outline,
    borderSoft: m.outlineVariant,
    borderStr: m.outline,
    fg: m.onSurface,
    fgDim: m.onSurfaceVariant,
    // M3 has two text emphases; a third, quieter one sits between onSurfaceVariant and outline so metadata keeps ≥4.5:1.
    fgMute: tone(palettes.neutralVariant, light ? 45 : 65),
    accent: m.primary,
    accentSoft: m.secondaryContainer,
    onAccentSoft: m.onSecondaryContainer,
    onAccent: m.onPrimary,
    ink: m.onSurface,
    onInk: m.surface,
    ok: statusColor('run-t', mode),
    online: statusColor('ok', mode),
    warn: statusColor('ask-t', mode),
    warnSoft: m.tertiaryContainer,
    err: m.error,
    errSoft: m.errorContainer,
    onFill: m.onError,
    add: statusColor('add', mode),
    del: statusColor('del', mode),
    press: `${m.onSurface}1F`,
    codeInline: m.surfaceContainerHighest
  }
}

export function usePalette(): Palette {
  const palettes = useTonalPalettes()
  const mode = useColorScheme() === 'light' ? 'light' : 'dark'
  return useMemo(() => mapPalette(palettes, mode), [palettes, mode])
}

export const projectData = { light: tokens.data.map(([light]) => light), dark: tokens.data.map(([, dark]) => dark) }

export function useProjectLook(ids: readonly string[]): (id: string, name: string) => { color: string; text: string } {
  const colors = projectData[useColorScheme() === 'light' ? 'light' : 'dark']
  const key = ids.join('\n')
  const tones = useMemo(() => {
    const assigned = new Map<string, number>()
    const used = new Set<number>()
    for (const id of key ? key.split('\n') : []) {
      const preferred = hashedProjectTone(id)
      let picked = preferred
      for (let step = 0; step < AUTO_PROJECT_COLOR_COUNT; step++) {
        const candidate = ((preferred - 1 + step) % AUTO_PROJECT_COLOR_COUNT) + 1
        if (!used.has(candidate)) { picked = candidate; break }
      }
      assigned.set(id, picked)
      used.add(picked)
    }
    return assigned
  }, [key])
  return (id, name) => ({ color: colors[(tones.get(id) ?? hashedProjectTone(id)) - 1], text: projectMonogram(name) })
}
