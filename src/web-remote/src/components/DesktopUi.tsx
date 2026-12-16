// 桌面端 ui 组件在网页版的轻量对应：输出和桌面端一样的类名与结构，样式来自 desktop-look.css 引入的桌面端样式文件
import type { ButtonHTMLAttributes, ReactElement, ReactNode } from 'react'
import { ChevronRight } from '@icons'

type BtnVariant = 'primary' | 'secondary' | 'ghost' | 'danger'
type BtnSize = 'md' | 'sm' | 'xs'

interface BtnProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: BtnVariant
  size?: BtnSize
  icon?: boolean
}

export function Btn({ variant = 'secondary', size = 'md', icon = false, className, children, type = 'button', ...rest }: BtnProps): ReactElement {
  const cls = ['ui-btn', `ui-btn--${variant}`, size !== 'md' ? `ui-btn--${size}` : '', icon ? 'ui-icon-btn' : '', className ?? '']
    .filter(Boolean)
    .join(' ')
  return (
    <button {...rest} type={type} className={cls}>
      <span className="ui-btn__label">{children}</span>
    </button>
  )
}

export function Chevron({ expanded }: { expanded?: boolean }): ReactElement {
  return (
    <span className="ui-chevron ui-collapsible__chevron" data-expanded={expanded === undefined ? undefined : expanded ? 'true' : 'false'} aria-hidden="true">
      <ChevronRight size={12} />
    </span>
  )
}

export function TermSpinner(): ReactElement {
  return (
    <span aria-hidden="true" className="ui-term-spinner" data-variant="orbit">
      {Array.from({ length: 9 }, (_, i) => (
        <span key={i} className="ui-term-spinner__pixel" />
      ))}
    </span>
  )
}

export function Shimmer({ active, children }: { active: boolean; children: string }): ReactElement {
  if (!active) return <>{children}</>
  return (
    <span className="ui-shimmer" data-active="true">
      <span className="ui-shimmer__base">{children}</span>
      <span className="ui-shimmer__win" aria-hidden="true">
        <span className="ui-shimmer__hi">{children}</span>
      </span>
    </span>
  )
}

export function CardStatus({ tone, icon, children }: { tone: 'ask' | 'fail' | 'muted'; icon: ReactNode; children: ReactNode }): ReactElement {
  return (
    <span data-tone={tone} className="ui-card__status">
      <span className="ui-card__status-icon" aria-hidden="true">{icon}</span>
      {children}
    </span>
  )
}

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${s % 60}s`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

export function formatClock(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
