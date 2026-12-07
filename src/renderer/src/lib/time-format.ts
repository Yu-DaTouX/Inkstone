export type HourCycle = 'h12' | 'h23'

let preference: HourCycle | undefined

export function setTimeFormatPreference(value: HourCycle | undefined): void {
  preference = value
}

export function timeFormatPreference(): HourCycle | undefined {
  return preference
}

// `fallback` keeps call sites that always showed 24-hour clocks unchanged until the user picks a format.
export function hourCycleOption(fallback?: HourCycle): { hourCycle?: HourCycle } {
  const cycle = preference ?? fallback
  return cycle ? { hourCycle: cycle } : {}
}
