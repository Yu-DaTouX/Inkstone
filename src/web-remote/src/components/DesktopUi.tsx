// 桌面端 ui 组件在网页版的轻量对应：输出和桌面端一样的类名与结构，样式来自 desktop-look.css 引入的桌面端样式文件
import { useEffect, useState, type ButtonHTMLAttributes, type ReactElement, type ReactNode } from 'react'
import { Check, ChevronRight, Copy, X } from '@icons'
import { BRAND_FRAME, BRAND_PROMPT, BRAND_VIEW_BOX } from '@shared/brand-geometry'
import { pixelGrid, type PixelVariant } from '@shared/pixel-animations'
import { installPixelSnap } from '@shared/pixel-snap'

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

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text)
  // 局域网 HTTP 没有 Clipboard API，但浏览器仍允许在点击事件中复制选区。
  const field = document.createElement('textarea')
  field.value = text
  field.readOnly = true
  field.style.cssText = 'position:fixed;inset:0 auto auto 0;opacity:0'
  const previous = document.activeElement
  document.body.append(field)
  try {
    field.select()
    if (!document.execCommand('copy')) throw new Error('copy')
  } finally {
    field.remove()
    if (previous instanceof HTMLElement) previous.focus({ preventScroll: true })
  }
}

export function CopyButton({ text, label = '复制', className }: { text: string; label?: string; className: string }): ReactElement {
  const [result, setResult] = useState<'已复制' | '复制失败' | null>(null)
  useEffect(() => {
    if (!result) return
    const timer = window.setTimeout(() => setResult(null), 1500)
    return () => window.clearTimeout(timer)
  }, [result])
  return (
    <Btn variant="ghost" size="sm" icon className={className} aria-label={result ?? label} title={result ?? label}
      onClick={() => void copyText(text).then(() => setResult('已复制'), () => setResult('复制失败'))}>
      {result === '已复制' ? <Check size={14} /> : result ? <X size={14} /> : <Copy size={14} />}
    </Btn>
  )
}

export function Chevron({ expanded }: { expanded?: boolean }): ReactElement {
  return (
    <span className="ui-chevron ui-collapsible__chevron" data-expanded={expanded === undefined ? undefined : expanded ? 'true' : 'false'} aria-hidden="true">
      <ChevronRight size={12} />
    </span>
  )
}

export function TermSpinner({ variant = 'orbit' }: { variant?: PixelVariant }): ReactElement {
  installPixelSnap()
  return (
    <span aria-hidden="true" className="ui-term-spinner" data-variant={variant} data-grid={pixelGrid(variant).size}>
      {pixelGrid(variant).cells.map((cell, i) => (
        <span key={i} className="ui-term-spinner__pixel" data-px={cell.state} style={cell.animation ? { animation: cell.animation } : undefined} />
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

// 桌面端 features/sidebar/BrandMark 的同一个图形，几何数据也取自同一个文件
export function BrandMark({ size = 14, className }: { size?: number; className?: string }): ReactElement {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={BRAND_VIEW_BOX}
      className={['brand-mark', className].filter(Boolean).join(' ')}
      aria-hidden
      style={{ width: size, height: size }}
    >
      <path
        d={BRAND_FRAME.path}
        fill="none"
        stroke="currentColor"
        strokeWidth={BRAND_FRAME.strokeWidth}
        strokeLinecap={BRAND_FRAME.linecap}
        strokeLinejoin={BRAND_FRAME.linejoin}
      />
      {BRAND_PROMPT.map((part) => (
        <path
          key={part.path}
          d={part.path}
          fill="none"
          stroke="currentColor"
          strokeWidth={part.strokeWidth}
          strokeLinecap={part.linecap}
          strokeLinejoin={part.linejoin}
        />
      ))}
    </svg>
  )
}

// 桌面端 ui/PanelToggleIcon 的左侧开合图标
export function PanelToggleIcon({ open = false, size = 16 }: { open?: boolean; size?: number }): ReactElement {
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
      data-icon="PanelToggleLeft"
      aria-hidden
    >
      <rect x="2" y="3" width="12" height="10" rx="2.5" />
      <path d="M5.5 3.4v9.2" />
      {open ? <rect x={2.4} y="3.7" width={3.1} height="8.6" rx="1.2" fill="currentColor" fillOpacity={0.35} stroke="none" /> : null}
    </svg>
  )
}

export type StatusDotKind = 'running' | 'awaiting' | 'ok' | 'fail' | 'idle'

export function StatusDot({ kind, className }: { kind: StatusDotKind; className?: string }): ReactElement {
  return <span className={['ui-status__dot', className].filter(Boolean).join(' ')} data-kind={kind} aria-hidden="true" />
}
