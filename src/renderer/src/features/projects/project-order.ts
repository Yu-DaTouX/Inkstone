/** Picker order: pinned first, then most recently updated. Sidebar groups keep their own order. */
export function pickerOrder(a: { pinned?: boolean; updatedAt: number }, b: { pinned?: boolean; updatedAt: number }): number {
  return Number(b.pinned === true) - Number(a.pinned === true) || b.updatedAt - a.updatedAt
}
