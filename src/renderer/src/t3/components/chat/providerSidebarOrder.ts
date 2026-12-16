export interface ProviderSlot {
  top: number;
  height: number;
}

// 拖动位移被夹在首尾之间，图标等高时中心只能“等于”末项中心；所以底边对齐末项底边（顶边对齐首项顶边）也算越过。
export function providerDropIndex(slots: ReadonlyArray<ProviderSlot>, from: number, dy: number): number {
  const dragged = slots[from];
  if (!dragged) return from;
  const top = dragged.top + dy;
  const center = top + dragged.height / 2;
  const bottom = top + dragged.height;
  let index = from;
  for (let i = from + 1; i < slots.length; i++) {
    const slot = slots[i]!;
    if (center > slot.top + slot.height / 2 || bottom >= slot.top + slot.height) index = i;
  }
  for (let i = from - 1; i >= 0; i--) {
    const slot = slots[i]!;
    if (center < slot.top + slot.height / 2 || top <= slot.top) index = i;
  }
  return index;
}

export function moveProviderAt<T>(items: ReadonlyArray<T>, from: number, to: number): T[] {
  const next = [...items];
  if (from < 0 || from >= next.length || to < 0 || to >= next.length || from === to) return next;
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item as T);
  return next;
}

// 侧栏只列出启用的供应商；未列出的保持原来的位置，只在列出的那些位置里换顺序。
export function mergeVisibleProviderOrder(
  all: ReadonlyArray<string>,
  visibleNext: ReadonlyArray<string>,
): string[] {
  const visible = new Set(visibleNext);
  const queue = [...visibleNext];
  const merged = all.map((id) => (visible.has(id) ? (queue.shift() as string) : id));
  return [...merged, ...queue];
}

// 稳定排序：没在保存顺序里的（新增的供应商）保持原相对次序排在末尾。
export function sortByProviderOrder<T extends { instanceId: string }>(
  entries: ReadonlyArray<T>,
  order: ReadonlyArray<string>,
): T[] {
  if (order.length === 0) return [...entries];
  const rank = (entry: T): number => {
    const index = order.indexOf(entry.instanceId);
    return index < 0 ? order.length : index;
  };
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => rank(a.entry) - rank(b.entry) || a.index - b.index)
    .map(({ entry }) => entry);
}
