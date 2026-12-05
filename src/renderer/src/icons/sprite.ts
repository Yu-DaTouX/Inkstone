import catalog from '../../../../scripts/design/icons/catalog.json'
import inkline from '../../../../scripts/design/icons/inkline.json'
import { iconSymbol } from './inkline-format.mjs'

export type IconName = keyof typeof catalog.icons
export const ICON_NAMES = (Object.keys(catalog.icons) as IconName[]).sort()
const geometry: Record<string, { d: string }> = inkline.icons
export const ICON_SPRITE = [...ICON_NAMES].sort((a, b) => a.localeCompare(b))
  .map(name => iconSymbol(name, geometry[catalog.icons[name].name].d.trim(), catalog)).join('')
