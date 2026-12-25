import type { ReactElement } from 'react'
import { Bell, ChevronDown, GitBranch, Maximize2, Monitor, Pin, RefreshCw, Search, Shield, X } from '@icons'

type IconProps = { size?: number }

const base = (size = 16) => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true
})

const wrap = (Comp: typeof Search, def: number) => ({ size = def }: IconProps): ReactElement => <Comp size={size} aria-hidden />

export const MaximizeIcon = wrap(Maximize2, 15)
export const SearchIcon = wrap(Search, 14)
export const CloseIcon = wrap(X, 15)
export const ChevronDownIcon = wrap(ChevronDown, 14)
export const BellIcon = wrap(Bell, 15)
export const BranchIcon = wrap(GitBranch, 15)
export const PinIcon = wrap(Pin, 14)
export const RefreshIcon = wrap(RefreshCw, 15)
export const MonitorIcon = wrap(Monitor, 14)
export const ShieldIcon = wrap(Shield, 14)

export function BrandIcon({ size = 15 }: IconProps): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="square" aria-hidden>
      <path d="M3.5 5.5 9 10l-5.5 4.5" />
      <path d="M10.5 15h6" />
    </svg>
  )
}

export function PanelLeftIcon({ size = 16, open = false }: IconProps & { open?: boolean }): ReactElement {
  return (
    <svg {...base(size)}>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M9 4v16" />
      {open ? <rect x="4.5" y="5.5" width="3" height="13" rx="0.7" fill="currentColor" stroke="none" opacity="0.35" /> : null}
    </svg>
  )
}

export function PanelRightIcon({ size = 16, open = false }: IconProps & { open?: boolean }): ReactElement {
  return (
    <svg {...base(size)}>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M15 4v16" />
      {open ? <rect x="16.5" y="5.5" width="3" height="13" rx="0.7" fill="currentColor" stroke="none" opacity="0.35" /> : null}
    </svg>
  )
}

/** 半折模式：上半屏立着、下半屏平放 */
export function HalfFoldIcon({ size = 16 }: IconProps): ReactElement {
  return (
    <svg {...base(size)}>
      <rect x="5" y="3" width="14" height="9" rx="1.5" />
      <path d="M5 15h14l2 5H3z" />
    </svg>
  )
}

export function HalfSplitIcon({ size = 15 }: IconProps): ReactElement {
  return (
    <svg {...base(size)}>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M12 4v16" />
    </svg>
  )
}

export function WifiIcon({ size = 14 }: IconProps): ReactElement {
  return <svg {...base(size)}><path d="M2 8.8a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0" /><path d="M12 19.5h.01" /></svg>
}
