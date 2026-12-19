// 手机端一次最多挂载的消息条数，以及「更早 / 更晚」每次挪动的条数（与历史分页同为 150）
export const WINDOW_MAX = 300
export const WINDOW_STEP = 150

// null 表示跟随最新：只挂最后 WINDOW_MAX 条；否则用两端消息 id 定位，toId 为 null 表示一直到尾部
export interface MessageWindow {
  fromId: string
  toId: string | null
}

export interface WindowRange {
  start: number
  end: number
}

function follow(length: number): WindowRange {
  return { start: Math.max(0, length - WINDOW_MAX), end: length }
}

export function windowRange(ids: readonly string[], win: MessageWindow | null): WindowRange {
  if (!win) return follow(ids.length)
  const start = ids.indexOf(win.fromId)
  if (start < 0) return follow(ids.length)
  if (win.toId === null) return { start, end: ids.length }
  const last = ids.indexOf(win.toId, start)
  return { start, end: last < 0 ? Math.min(ids.length, start + WINDOW_MAX) : last + 1 }
}

export function windowOf(ids: readonly string[], range: WindowRange): MessageWindow | null {
  const start = Math.max(0, Math.min(range.start, ids.length))
  const end = Math.max(start, Math.min(range.end, ids.length))
  if (end >= ids.length && ids.length - start <= WINDOW_MAX) return null
  if (start >= end) return null
  return { fromId: ids[start], toId: end >= ids.length ? null : ids[end - 1] }
}

export function earlierRange(range: WindowRange, from = range.start): WindowRange {
  const start = Math.max(0, from - WINDOW_STEP)
  return { start, end: Math.min(range.end, start + WINDOW_MAX) }
}

export function laterRange(range: WindowRange, length: number): WindowRange {
  const end = Math.min(length, range.end + WINDOW_STEP)
  return { start: Math.max(range.start, end - WINDOW_MAX), end }
}
