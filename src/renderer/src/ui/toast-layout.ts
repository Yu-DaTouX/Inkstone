export interface ToastBox {
  left: number
  top: number
  right: number
  bottom: number
}

export function toastShiftDeltas(previous: ReadonlyMap<string, number>, next: ReadonlyMap<string, number>): Map<string, number> {
  const deltas = new Map<string, number>()
  for (const [key, top] of next) {
    const before = previous.get(key)
    if (before === undefined) continue
    const delta = before - top
    if (Math.abs(delta) >= 1) deltas.set(key, delta)
  }
  return deltas
}

export function boxesOverlap(a: ToastBox | null, b: ToastBox | null): boolean {
  if (!a || !b) return false
  if (a.right <= a.left || a.bottom <= a.top || b.right <= b.left || b.bottom <= b.top) return false
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
}

export function toastTextClipped(parts: ReadonlyArray<{ scrollHeight: number; clientHeight: number; scrollWidth: number; clientWidth: number } | null>): boolean {
  return parts.some((part) => !!part && (part.scrollHeight - part.clientHeight > 1 || part.scrollWidth - part.clientWidth > 1))
}
