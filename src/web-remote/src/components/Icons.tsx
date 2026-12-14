import type { ReactElement } from 'react'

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

export function HalfSplitIcon({ size = 15 }: IconProps): ReactElement {
  return (
    <svg {...base(size)}>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M12 4v16" />
    </svg>
  )
}

export function MaximizeIcon({ size = 15 }: IconProps): ReactElement {
  return (
    <svg {...base(size)}>
      <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
    </svg>
  )
}

export function SearchIcon({ size = 14 }: IconProps): ReactElement {
  return (
    <svg {...base(size)}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  )
}

export function EditNewIcon({ size = 15 }: IconProps): ReactElement {
  return (
    <svg {...base(size)}>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  )
}

export function PaperclipIcon({ size = 16 }: IconProps): ReactElement {
  return (
    <svg {...base(size)}>
      <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </svg>
  )
}

export function SendIcon({ size = 15 }: IconProps): ReactElement {
  return <svg {...base(size)}><path d="M12 19V5M6 11l6-6 6 6" /></svg>
}
export function StopIcon({ size = 14 }: IconProps): ReactElement {
  return <svg {...base(size)}><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" /></svg>
}
export function SettingsIcon({ size = 15 }: IconProps): ReactElement {
  return <svg {...base(size)}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" /></svg>
}
export function LayersIcon({ size = 15 }: IconProps): ReactElement {
  return <svg {...base(size)}><path d="m12 2 9 5-9 5-9-5 9-5Z" /><path d="m3 12 9 5 9-5" /><path d="m3 17 9 5 9-5" /></svg>
}
export function CloseIcon({ size = 15 }: IconProps): ReactElement {
  return <svg {...base(size)}><path d="M18 6 6 18M6 6l12 12" /></svg>
}
export function ChevronDownIcon({ size = 14 }: IconProps): ReactElement {
  return <svg {...base(size)}><path d="m6 9 6 6 6-6" /></svg>
}
export function ChevronRightIcon({ size = 14 }: IconProps): ReactElement {
  return <svg {...base(size)}><path d="m9 6 6 6-6 6" /></svg>
}
export function BellIcon({ size = 15 }: IconProps): ReactElement {
  return <svg {...base(size)}><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></svg>
}
export function FileIcon({ size = 14 }: IconProps): ReactElement {
  return <svg {...base(size)}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" /><path d="M14 2v6h6" /></svg>
}
export function BranchIcon({ size = 15 }: IconProps): ReactElement {
  return <svg {...base(size)}><circle cx="6" cy="6" r="2.5" /><circle cx="18" cy="6" r="2.5" /><circle cx="6" cy="18" r="2.5" /><path d="M6 8.5v7M18 8.5c0 4-3 5.5-12 5.5" /></svg>
}
export function PinIcon({ size = 14 }: IconProps): ReactElement {
  return <svg {...base(size)}><path d="M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6a1 1 0 0 1 1-1h1V3H7v2h1a1 1 0 0 1 1 1Z" /></svg>
}
export function TrashIcon({ size = 13 }: IconProps): ReactElement {
  return <svg {...base(size)}><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" /></svg>
}
export function RefreshIcon({ size = 15 }: IconProps): ReactElement {
  return <svg {...base(size)}><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" /><path d="M21 3v5h-5" /></svg>
}
export function ListFlatIcon({ size = 14 }: IconProps): ReactElement {
  return <svg {...base(size)}><path d="M4 6h16M4 12h16M4 18h10" /></svg>
}
export function FoldersIcon({ size = 14 }: IconProps): ReactElement {
  return <svg {...base(size)}><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" /></svg>
}
