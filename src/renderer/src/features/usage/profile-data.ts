import type { UsageStatsView } from '../../../../shared/usage-stats'

type Heat = UsageStatsView['heat']

export interface UsageStreaks {
  current: number
  longest: number
  activeDays: number
}

// A streak that ended yesterday still counts as current: today simply has no usage yet.
export function usageStreaks(heat: Heat): UsageStreaks {
  let longest = 0
  let run = 0
  let activeDays = 0
  for (const day of heat) {
    if (day.tokens > 0) {
      activeDays++
      run++
      if (run > longest) longest = run
    } else run = 0
  }
  let end = heat.length - 1
  if (end >= 0 && !(heat[end].tokens > 0)) end--
  let current = 0
  for (let i = end; i >= 0 && heat[i].tokens > 0; i--) current++
  return { current, longest, activeDays }
}

export type HeatLevel = 0 | 1 | 2 | 3 | 4

export interface HeatCell {
  date: string
  tokens: number
  level: HeatLevel
}

export interface ContributionGrid {
  weeks: HeatCell[][]
  months: Array<{ col: number; month: number }>
}

function quantile(sorted: readonly number[], q: number): number {
  if (!sorted.length) return 0
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
}

// Levels follow quartiles of active days, so one huge day does not flatten the rest of the year.
export function contributionGrid(heat: Heat): ContributionGrid {
  const active = heat.map((day) => day.tokens).filter((n) => n > 0).sort((a, b) => a - b)
  const cuts = [quantile(active, 0.25), quantile(active, 0.5), quantile(active, 0.75)]
  const levelOf = (tokens: number): HeatLevel => {
    if (!(tokens > 0)) return 0
    if (tokens <= cuts[0]) return 1
    if (tokens <= cuts[1]) return 2
    if (tokens <= cuts[2]) return 3
    return 4
  }
  const weeks: HeatCell[][] = []
  for (let i = 0; i < heat.length; i += 7) {
    weeks.push(heat.slice(i, i + 7).map((day) => ({ date: day.date, tokens: day.tokens, level: levelOf(day.tokens) })))
  }
  return { weeks, months: monthLabels(weeks) }
}

function monthLabels(weeks: readonly HeatCell[][]): ContributionGrid['months'] {
  const months: ContributionGrid['months'] = []
  let previous = -1
  weeks.forEach((week, col) => {
    const month = Number(week[0].date.slice(5, 7)) - 1
    if (month !== previous) months.push({ col, month })
    previous = month
  })
  if (months.length > 1 && months[1].col - months[0].col < 3) months.shift()
  return months
}

// How many week columns fit a width without cells shrinking below minCell.
export function weeksThatFit(width: number, minCell: number, gap: number): number {
  if (!(width > 0)) return 0
  return Math.max(1, Math.floor((width + gap) / (minCell + gap)))
}

// Keeps the newest weeks so today stays at the right edge when the grid has to drop columns.
export function recentWeeks(grid: ContributionGrid, count: number): ContributionGrid {
  const start = Math.max(0, grid.weeks.length - Math.max(1, Math.floor(count)))
  if (start === 0) return grid
  const weeks = grid.weeks.slice(start)
  return { weeks, months: monthLabels(weeks) }
}

export interface HourBar {
  hour: number
  value: number
  ratio: number
}

export type DayPeriod = 'night' | 'morning' | 'afternoon' | 'evening'

const PERIODS: ReadonlyArray<readonly [DayPeriod, number]> = [['night', 0], ['morning', 6], ['afternoon', 12], ['evening', 18]]

export interface HourProfile {
  bars: HourBar[]
  peak: number
  period: DayPeriod
  periodShare: number
}

export function hourProfile(hours: readonly number[] | undefined): HourProfile | null {
  if (!hours || hours.length !== 24) return null
  const total = hours.reduce((sum, n) => sum + (n > 0 ? n : 0), 0)
  if (!(total > 0)) return null
  const max = Math.max(...hours)
  const bars = hours.map((value, hour) => ({ hour, value, ratio: value > 0 ? value / max : 0 }))
  const periods = PERIODS.map(([period, from]) => [period, hours.slice(from, from + 6).reduce((sum, n) => sum + (n > 0 ? n : 0), 0)] as const)
  const [period, value] = periods.reduce((best, item) => (item[1] > best[1] ? item : best))
  return { bars, peak: hours.indexOf(max), period, periodShare: value / total }
}
