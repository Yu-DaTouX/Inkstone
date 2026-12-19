import { pick } from './ui-lang'

export const CURRENCY_SYMBOL: Record<string, string> = {
  USD: '$',
  CNY: '¥',
  EUR: '€',
  GBP: '£',
  JPY: '¥'
}

export function money(v: number | null, cur?: string): string {
  if (v === null) return pick('余额未提供', 'Balance not provided')
  const code = (cur ?? 'USD').toUpperCase()
  if (code === 'PERCENT') return `${v.toFixed(1)}%`
  if (code === 'UNLIMITED') return pick('不限', 'Unlimited')
  if (code === 'CREDITS') return v.toLocaleString('en-US', { maximumFractionDigits: 2 })
  const sym = CURRENCY_SYMBOL[code]
  return sym ? `${sym}${v.toFixed(2)}` : `${v.toFixed(2)} ${code}`
}
