import type { ReactElement, SVGProps } from 'react'

interface PanelToggleIconProps extends Omit<SVGProps<SVGSVGElement>, 'ref'> {
  side: 'left' | 'right'
  open?: boolean
  size?: number
}

export function PanelToggleIcon({ side, open = false, size = 16, ...rest }: PanelToggleIconProps): ReactElement {
  const right = side === 'right'
  const dividerX = right ? 10.5 : 5.5
  const stripX = right ? 10.5 : 2
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="ui-icon"
      data-icon={right ? 'PanelToggleRight' : 'PanelToggleLeft'}
      aria-hidden
      {...rest}
    >
      <rect x="2" y="3" width="12" height="10" rx="2.5" />
      <path d={`M${dividerX} 3.4v9.2`} />
      {open ? <rect x={stripX + (right ? 0 : 0.4)} y="3.7" width={3.1} height="8.6" rx="1.2" fill="currentColor" fillOpacity={0.35} stroke="none" /> : null}
    </svg>
  )
}
