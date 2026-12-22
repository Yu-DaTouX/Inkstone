import type { YearRecap } from '../../../../shared/year-recap'

const at = (date: string): Date => new Date(`${date}T12:00:00`)

export function dayName(date: string, lang: string): string {
  return at(date).toLocaleDateString(lang, { month: 'long', day: 'numeric' })
}

export function monthName(month: string, lang: string): string {
  return at(`${month}-01`).toLocaleDateString(lang, { month: 'short' })
}

const DAWN_MINUTES = 5 * 60

export function clock(minutes: number, lang: string): string {
  const time = `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`
  return lang === 'en-US' ? `${time} am` : `${minutes < DAWN_MINUTES ? '凌晨' : '早上'} ${time}`
}

export function roughNumber(value: number, lang: string): string {
  return value.toLocaleString(lang, { notation: 'compact', maximumFractionDigits: 1 })
}

export function peakHour(hours: readonly number[]): number {
  return hours.indexOf(Math.max(...hours))
}

export interface RecapMonth {
  month: string
  start: number
  count: number
}

export function recapMonths(days: YearRecap['days']): RecapMonth[] {
  const months: RecapMonth[] = []
  days.forEach((day, i) => {
    const month = day.date.slice(0, 7)
    if (months.at(-1)?.month !== month) months.push({ month, start: i, count: 0 })
    months[months.length - 1].count += day.count
  })
  return months
}

// 一月打开时，要回望的是刚过完的那一年
export function recapYear(now: Date): number {
  return now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear()
}

export function weekdayName(day: number, lang: string, style: 'narrow' | 'long' = 'narrow'): string {
  // 2026-02-01 是周日
  return at(`2026-02-0${day + 1}`).toLocaleDateString(lang, { weekday: style })
}

export interface Cell {
  x: number
  y: number
  width: number
  height: number
}

const NARROWEST = 0.14

/** 单位正方形按份额切块：每次把份额分成最接近的两半，沿长边切开；太小的份额撑到还放得下字 */
export function treemap(values: readonly number[]): Cell[] {
  const sum = values.reduce((total, value) => total + value, 0) || 1
  const shares = values.map((value) => Math.max(0.035, value / sum))
  const cells: Cell[] = new Array(values.length)
  const cut = (from: number, to: number, cell: Cell): void => {
    if (to - from <= 1) {
      if (to > from) cells[from] = cell
      return
    }
    const total = shares.slice(from, to).reduce((a, b) => a + b, 0)
    let split = from + 1
    let part = shares[from]
    while (split < to - 1 && Math.abs(part + shares[split] - total / 2) < Math.abs(part - total / 2)) part += shares[split++]
    const share = Math.min(1 - NARROWEST, Math.max(NARROWEST, part / total))
    // 画面偏宽，竖切从宽一些才开始算长边
    if (cell.width * 1.25 >= cell.height) {
      cut(from, split, { ...cell, width: cell.width * share })
      cut(split, to, { ...cell, x: cell.x + cell.width * share, width: cell.width * (1 - share) })
    } else {
      cut(from, split, { ...cell, height: cell.height * share })
      cut(split, to, { ...cell, y: cell.y + cell.height * share, height: cell.height * (1 - share) })
    }
  }
  cut(0, values.length, { x: 0, y: 0, width: 1, height: 1 })
  return cells
}
