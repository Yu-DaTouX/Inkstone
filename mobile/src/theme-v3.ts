import tokens from '../../src/renderer/src/design/tokens.json'
import type { Palette } from './theme'

export const THEME_V3_ENABLED = true

export interface PaletteV3 extends Palette {
  ink: string
  inkHover: string
  onInk: string
}

function mapPalette(index: 0 | 1): PaletteV3 {
  const color = (name: keyof typeof tokens.color) => tokens.color[name][index]
  return {
    bg0: color('bg'),
    bg1: color('side'),
    bg2: color('surface'),
    bg3: color('hover'),
    bubble: color('bubble'),
    field: color('field'),
    surface: color('surface'),
    surface3: color('surface-3'),
    sunken: color('sunken'),
    border: color('line2'),
    borderSoft: color('line'),
    borderStr: color('line2'),
    fg: color('fg'),
    fgDim: color('fg2'),
    fgMute: color('fg3'),
    accent: color('accent-t'),
    accentSoft: color('sel'),
    accentLine: color('accent'),
    onAccent: color('on-ink'),
    ok: color('run-t'),
    online: color('ok'),
    warn: color('ask-t'),
    warnSoft: color('ask-bg'),
    err: color('fail-t'),
    errSoft: color('fail-bg'),
    fail: color('fail'),
    onFill: color('on-fill'),
    add: color('add'),
    del: color('del'),
    press: color('press'),
    codeInline: color('code-inline-bg'),
    btnPrimary: color('btn-primary'),
    onBtnPrimary: color('on-btn-primary'),
    ink: color('ink'),
    inkHover: color('ink-hover'),
    onInk: color('on-ink')
  }
}

export const v3PaletteLight: PaletteV3 = mapPalette(0)
export const v3PaletteDark: PaletteV3 = mapPalette(1)

export const v3Data = { light: tokens.data.map(([light]) => light), dark: tokens.data.map(([, dark]) => dark) }

export function v3Palette(mode: 'light' | 'dark'): PaletteV3 {
  return mode === 'light' ? v3PaletteLight : v3PaletteDark
}
