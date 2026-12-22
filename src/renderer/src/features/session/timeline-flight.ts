export const FLIGHT_INSET_PX = 24
export const FLIGHT_FRAME_CAP_MS = 34
export const FLIGHT_SETTLE_FRAMES = 30
export const FLIGHT_SETTLE_STILL = 2

const LEAD_MS = 120
const LAND_MS = 280
const LEAD_SCREENS = 0.35
const LAND_SCREENS = 0.6
const CRUISE_MIN_MS = 60
const CRUISE_MAX_MS = 120
const CRUISE_MS_PER_OCTAVE = 36
const NEAR_MIN_MS = 200
const NEAR_MAX_MS = 420
const NEAR_MS_PER_ROOT_SCREEN = 140
const NEAR_LIMIT = 1.5
const LANDING_ROWS_MAX = 12
const GHOST_ROWS_MAX = 64

export interface FlightPlan {
  far: boolean
  duration: number
  lead: number
  land: number
  leadMs: number
  cruiseMs: number
  landMs: number
}

export type FlightPhase = 'lead' | 'cruise' | 'land' | 'done'

export function planFlight(distance: number, viewport: number): FlightPlan {
  const view = Math.max(1, viewport)
  const lead = view * LEAD_SCREENS
  const land = view * LAND_SCREENS
  if (distance <= (lead + land) * NEAR_LIMIT) {
    const duration = distance <= 0.5 ? 0 : Math.round(Math.min(NEAR_MAX_MS, NEAR_MIN_MS + NEAR_MS_PER_ROOT_SCREEN * Math.sqrt(distance / view)))
    return { far: false, duration, lead: 0, land: 0, leadMs: 0, cruiseMs: 0, landMs: 0 }
  }
  const cruise = distance - lead - land
  const cruiseMs = Math.round(Math.min(CRUISE_MAX_MS, CRUISE_MIN_MS + CRUISE_MS_PER_OCTAVE * Math.log2(1 + cruise / view)))
  return { far: true, duration: LEAD_MS + cruiseMs + LAND_MS, lead, land, leadMs: LEAD_MS, cruiseMs, landMs: LAND_MS }
}

export function flightPhase(plan: FlightPlan, elapsed: number): FlightPhase {
  if (elapsed >= plan.duration) return 'done'
  if (!plan.far) return 'land'
  if (elapsed < plan.leadMs) return 'lead'
  return elapsed < plan.leadMs + plan.cruiseMs ? 'cruise' : 'land'
}

export interface GhostGeometry {
  count: number
  findIndex(offset: number): number
  offset(index: number): number
  size(index: number): number
}

/** 一段首尾相接的残影：start 从 at 往下排，end 贴着 at 往上排 */
export interface GhostRun {
  align: 'start' | 'end'
  at: number
  height: number
  rows: number[]
}

// 没渲染过的行只有统一的估算高度，照着摆会在短消息后面、没有文字的回合处留出大片空白。
// 所以残影只管首尾相接地铺满视口，只在贴着真实行的地方对齐边缘。
// minHeight 是文字高度的下限（没有文字为 0）：估小只会多排一条被裁掉，估大才会露白。
export function ghostRuns(geometry: GhostGeometry, top: number, viewport: number, isReal: (index: number) => boolean, minHeight: (index: number) => number): GhostRun[] {
  const { count } = geometry
  if (count <= 0 || viewport <= 0) return []
  const fill = (from: number, end: number, room: number): { rows: number[]; full: boolean } => {
    const rows: number[] = []
    const step = from < end ? 1 : -1
    let used = 0
    for (let index = from; index !== end && used < room && rows.length < GHOST_ROWS_MAX; index += step) {
      const height = minHeight(index)
      if (height <= 0) continue
      rows.push(index)
      used += height
    }
    return { rows, full: used >= room }
  }

  const first = Math.min(count - 1, Math.max(0, geometry.findIndex(top)))
  const real: Array<{ first: number; last: number; top: number; bottom: number }> = []
  for (let index = first; index < count; index += 1) {
    const start = geometry.offset(index) - top
    if (start >= viewport) break
    const end = start + geometry.size(index)
    if (end <= 0 || !isReal(index)) continue
    const run = real.at(-1)
    if (run?.last === index - 1) {
      run.last = index
      run.bottom = end
    } else real.push({ first: index, last: index, top: start, bottom: end })
  }

  const runs: GhostRun[] = []
  if (!real.length) {
    const size = geometry.size(first)
    const at = size > 0 ? -clamp01((top - geometry.offset(first)) / size) * minHeight(first) : 0
    const below = fill(first, count, viewport - at)
    if (below.full) runs.push({ align: 'start', at, height: viewport - at, rows: below.rows })
    else runs.push({ align: 'end', at: viewport, height: viewport, rows: fill(count - 1, -1, viewport).rows })
  } else {
    if (real[0].top > 0 && real[0].first > 0) runs.push({ align: 'end', at: real[0].top, height: viewport, rows: fill(real[0].first - 1, -1, real[0].top).rows })
    real.forEach((run, order) => {
      const next = real[order + 1]
      const room = (next?.top ?? viewport) - run.bottom
      if (room > 0 && run.last + 1 < count) runs.push({ align: 'start', at: run.bottom, height: room, rows: fill(run.last + 1, next?.first ?? count, room).rows })
    })
  }
  return runs.filter((run) => run.rows.length > 0)
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value))
}

export function flightTravel(plan: FlightPlan, elapsed: number, distance: number): number {
  if (distance <= 0) return 0
  if (elapsed >= plan.duration) return distance
  if (!plan.far) {
    const t = clamp01(elapsed / Math.max(1, plan.duration))
    return distance * t * t * (3 - 2 * t)
  }
  const lead = Math.min(plan.lead, distance / 2)
  const land = Math.min(plan.land, distance / 2)
  if (elapsed < plan.leadMs) {
    const t = clamp01(elapsed / plan.leadMs)
    return lead * t * t
  }
  if (elapsed < plan.leadMs + plan.cruiseMs) {
    const u = clamp01((elapsed - plan.leadMs) / plan.cruiseMs)
    const from = lead
    const to = distance - land
    const span = to - from
    const leave = Math.min((2 * lead) / plan.leadMs * plan.cruiseMs, span * 3)
    const enter = Math.min((3 * land) / plan.landMs * plan.cruiseMs, span * 3)
    const u2 = u * u
    const u3 = u2 * u
    const value = (2 * u3 - 3 * u2 + 1) * from + (u3 - 2 * u2 + u) * leave + (-2 * u3 + 3 * u2) * to + (u3 - u2) * enter
    return Math.min(to, Math.max(from, value))
  }
  const u = clamp01((elapsed - plan.leadMs - plan.cruiseMs) / plan.landMs)
  const rest = 1 - u
  return distance - land * rest * rest * rest
}

export function landingIndices(target: number, around: readonly number[], count: number): number[] {
  const picked = new Set<number>()
  for (const index of [target, target + 1, target - 1, target + 2, ...around]) {
    if (picked.size >= LANDING_ROWS_MAX) break
    if (Number.isInteger(index) && index >= 0 && index < count) picked.add(index)
  }
  return [...picked].sort((a, b) => a - b)
}
