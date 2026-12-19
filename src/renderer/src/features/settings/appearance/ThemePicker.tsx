import { useRef, type CSSProperties, type KeyboardEvent, type ReactElement } from 'react'
import type { ThemeChoice } from './theme-reveal'
import './theme-picker.css'

// 缩略图颜色取自 tokens.json 对应主题的真实值；预览别的主题，不能跟随当前主题变量
const PALETTES: Record<'light' | 'dark' | 'oled', CSSProperties> = {
  light: {
    '--tp-bg': '#FAFAFA',
    '--tp-side': '#F4F4F5',
    '--tp-line': 'rgba(24,24,27,.1)',
    '--tp-text': 'rgba(24,24,27,.16)',
    '--tp-surface': '#FFFFFF',
    '--tp-accent': '#5E9FE8'
  } as CSSProperties,
  dark: {
    '--tp-bg': '#0F0F0F',
    '--tp-side': '#1C1C1C',
    '--tp-line': 'rgba(255,255,255,.1)',
    '--tp-text': 'rgba(255,255,255,.2)',
    '--tp-surface': '#171717',
    '--tp-accent': '#5E9FE8'
  } as CSSProperties,
  oled: {
    '--tp-bg': '#000000',
    '--tp-side': '#111111',
    '--tp-line': 'rgba(255,255,255,.12)',
    '--tp-text': 'rgba(255,255,255,.2)',
    '--tp-surface': '#000000',
    '--tp-accent': '#5E9FE8'
  } as CSSProperties
}

function Mock({ palette, className }: { palette: keyof typeof PALETTES; className?: string }): ReactElement {
  return (
    <span className={className ? `tp-mock ${className}` : 'tp-mock'} style={PALETTES[palette]} aria-hidden="true">
      <span className="tp-side">
        <span className="tp-logo" />
      </span>
      <span className="tp-main">
        <span className="tp-bar tp-out" style={{ width: '58%' }} />
        <span className="tp-bar" style={{ width: '62%' }} />
        <span className="tp-bar" style={{ width: '40%' }} />
        <span className="tp-bar" style={{ width: '70%' }} />
        <span className="tp-bar tp-out" style={{ width: '46%' }} />
        <span className="tp-input">
          <span className="tp-send" />
        </span>
      </span>
    </span>
  )
}

export interface ThemePickerOption {
  value: ThemeChoice
  label: string
  testId: string
}

export function ThemePicker({
  label,
  value,
  options,
  systemDark = 'dark',
  onChange
}: {
  label: string
  value: ThemeChoice
  options: readonly ThemePickerOption[]
  /** 「跟随系统」缩略图右半边画深灰还是 OLED 黑 */
  systemDark?: 'dark' | 'oled'
  onChange: (value: ThemeChoice, from: HTMLElement) => void
}): ReactElement {
  const refs = useRef<(HTMLButtonElement | null)[]>([])
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    event.preventDefault()
    const index = options.findIndex((option) => option.value === value)
    const nextIndex = (index + step + options.length) % options.length
    const target = refs.current[nextIndex]
    if (!target) return
    target.focus()
    onChange(options[nextIndex].value, target)
  }
  return (
    <div className="tp-grid" role="radiogroup" aria-label={label} data-testid="v3-theme" onKeyDown={onKeyDown}>
      {options.map((option, index) => {
        const checked = option.value === value
        return (
          <button
            key={option.value}
            ref={(element) => {
              refs.current[index] = element
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            className="tp-option"
            data-testid={option.testId}
            onClick={(event) => {
              if (!checked) onChange(option.value, event.currentTarget)
            }}
          >
            <span className="tp-frame">
              {option.value === 'system' ? (
                <>
                  <Mock palette="light" />
                  <Mock palette={systemDark} className="tp-half" />
                </>
              ) : (
                <Mock palette={option.value} />
              )}
            </span>
            <span className="tp-label">{option.label}</span>
          </button>
        )
      })}
    </div>
  )
}
