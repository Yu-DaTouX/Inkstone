import { computeBottomTarget, type ReadingAnchor, type ScrollMetrics, type VirtualBounds } from './scroll-follow'
import { parseDuration } from '../../ui/motion-model'

export interface ScrollSnapshot {
  top: number
  bottom: boolean
  anchor: ReadingAnchor | null
}

const STORAGE_KEY = 'yan.scroll-snapshots'
const SNAPSHOT_LIMIT = 32

function loadSnapshots(): Map<string, ScrollSnapshot> {
  try {
    const raw = typeof sessionStorage === 'undefined' ? null : sessionStorage.getItem(STORAGE_KEY)
    const entries = raw ? (JSON.parse(raw) as [string, ScrollSnapshot][]) : []
    return new Map(entries.slice(-SNAPSHOT_LIMIT))
  } catch {
    return new Map()
  }
}

const snapshots = loadSnapshots()
let persistTimer: ReturnType<typeof setTimeout> | undefined

function writeSnapshots(): void {
  if (persistTimer !== undefined) clearTimeout(persistTimer)
  persistTimer = undefined
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify([...snapshots]))
  } catch {
    return
  }
}

function persistSnapshots(): void {
  if (persistTimer !== undefined) return
  persistTimer = setTimeout(writeSnapshots, 300)
}

if (typeof window !== 'undefined') window.addEventListener('pagehide', () => { if (persistTimer !== undefined) writeSnapshots() })

function scrollKey(identity: string): string {
  const key = identity.replace(/\\/g, '/')
  return /^[a-z]:\//i.test(key) ? key.toLowerCase() : key
}

export function readScrollSnapshot(identity: string): ScrollSnapshot | undefined {
  return snapshots.get(scrollKey(identity))
}

export function saveScrollSnapshot(identity: string, snapshot: ScrollSnapshot): void {
  if (!identity) return
  const key = scrollKey(identity)
  snapshots.delete(key)
  snapshots.set(key, snapshot.bottom ? { ...snapshot, anchor: null } : snapshot)
  while (snapshots.size > SNAPSHOT_LIMIT) {
    const oldest = snapshots.keys().next().value
    if (oldest === undefined) break
    snapshots.delete(oldest)
  }
  persistSnapshots()
}

export function domMetrics(el: HTMLElement): ScrollMetrics {
  return { offset: el.scrollTop, size: el.scrollHeight, viewport: el.clientHeight }
}

const BLOCK_DEPTH = 6

function blockAnchor(turn: HTMLElement, base: number): { path: number[]; sub: number } {
  const path: number[] = []
  let current: HTMLElement = turn
  while (path.length < BLOCK_DEPTH) {
    let found = -1
    const kids = current.children
    for (let index = 0; index < kids.length; index += 1) {
      const rect = kids[index].getBoundingClientRect()
      if (rect.height > 0 && rect.bottom > base) {
        found = index
        break
      }
    }
    if (found < 0) break
    const kid = kids[found]
    if (!(kid instanceof HTMLElement)) break
    path.push(found)
    current = kid
    if (kid.getBoundingClientRect().top >= base) break
  }
  return { path, sub: base - current.getBoundingClientRect().top }
}

export function resolveAnchorPoint(turn: HTMLElement, anchor: ReadingAnchor): number | null {
  if (!anchor.path || anchor.sub === undefined) return null
  let current: HTMLElement = turn
  for (const index of anchor.path) {
    const kid = current.children[index]
    if (!(kid instanceof HTMLElement)) return null
    current = kid
  }
  return current.getBoundingClientRect().top + anchor.sub
}

export function domReadingAnchors(box: HTMLElement): { snapshot: ReadingAnchor | null; resize: ReadingAnchor | null } {
  const base = box.getBoundingClientRect().top
  let snapshot: ReadingAnchor | null = null
  let resize: ReadingAnchor | null = null
  let containing: ReadingAnchor | null = null
  for (const node of box.querySelectorAll<HTMLElement>('.v3-msg[data-turn-id]')) {
    const turnId = node.dataset.turnId
    if (!turnId) continue
    const rect = node.getBoundingClientRect()
    if (!snapshot && rect.bottom > base) {
      const block = blockAnchor(node, base)
      snapshot = { turnId, offset: Math.max(0, base - rect.top), path: block.path, sub: block.sub }
      containing = { turnId, offset: rect.top - base, path: block.path, sub: block.sub }
    }
    if (!resize && rect.top - base >= -1) resize = { turnId, offset: rect.top - base }
    if (snapshot && resize) break
  }
  if (containing && (!resize || resize.offset > box.clientHeight)) resize = containing
  return { snapshot, resize }
}

export function domAnchor(box: HTMLElement): ReadingAnchor | null {
  return domReadingAnchors(box).snapshot
}

export function restoreDomScroll(box: HTMLElement, snapshot: ScrollSnapshot | undefined): void {
  const anchor = snapshot?.anchor
  const node = anchor ? [...box.querySelectorAll<HTMLElement>('.v3-msg[data-turn-id]')].find((el) => el.dataset.turnId === anchor.turnId) : undefined
  if (!snapshot || snapshot.bottom) box.scrollTop = box.scrollHeight
  else if (anchor && node) {
    const point = resolveAnchorPoint(node, anchor)
    box.scrollTop = Math.max(0, point === null
      ? node.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop + anchor.offset
      : point - box.getBoundingClientRect().top + box.scrollTop)
  } else box.scrollTop = snapshot.top
}

export interface SettleAnchor {
  node: HTMLElement
  top: number
  // 答复还没显示就结束的回合，node 取过程区或它后面的内容，可能随折叠一起卸载；提交后依次改用这里还在的那个
  fallback?: { node: HTMLElement; top: number }[]
  tailGap?: number | null
  above?: Map<HTMLElement, number>
}

const TAIL_ROW = '.v3-stream-row--tail'
const PROCESS_AREA = '[data-testid="v3-spread"]'

/** virtua 给还没量到高度的行挂 visibility: hidden，此时行位与总高都是估算值。 */
export function tailUnmeasured(box: HTMLElement): boolean {
  return box.querySelector<HTMLElement>(TAIL_ROW)?.parentElement?.style?.visibility === 'hidden'
}

export function readTailBottomInView(box: HTMLElement): number | null {
  const tail = box.querySelector<HTMLElement>(TAIL_ROW)
  if (!tail) return null
  const rect = tail.getBoundingClientRect()
  if (rect.height <= 0) return null
  return rect.bottom - box.getBoundingClientRect().top
}

export function tailGap(box: HTMLElement): number | null {
  if (box.clientHeight <= 0) return null
  const bottomInView = readTailBottomInView(box)
  if (bottomInView === null) return null
  return Math.max(0, box.scrollHeight - box.scrollTop - bottomInView)
}

export function pinnedBottomTop(box: HTMLElement, gap: number | null | undefined, virtual?: VirtualBounds | null): number {
  const tailBottomInView = gap == null ? null : readTailBottomInView(box)
  return computeBottomTarget({
    scrollTop: box.scrollTop,
    scrollHeight: box.scrollHeight,
    clientHeight: box.clientHeight,
    virtual: virtual ?? (tailBottomInView !== null ? { scrollSize: box.scrollHeight, viewportSize: box.clientHeight } : null),
    tailBottomInView,
    gap
  })
}

function readingNodeAnchor(box: HTMLElement): SettleAnchor | null {
  const rect = box.getBoundingClientRect()
  const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + Math.min(48, rect.height / 4))
  if (!(hit instanceof HTMLElement) || hit === box || !box.contains(hit)) return null
  const node = hit.closest<HTMLElement>('[data-testid="v3-process"]') ?? hit
  return { node, top: node.getBoundingClientRect().top - rect.top }
}

export function settleAnchor(box: HTMLElement, following = true): SettleAnchor | null {
  if (box.clientHeight <= 0) return null
  if (!following) {
    const reading = readingNodeAnchor(box)
    if (reading) return reading
  }
  const turns = box.querySelectorAll<HTMLElement>('.v3-msg.assistant[data-turn-id]')
  const turn = turns[turns.length - 1]
  const process = turn?.querySelector<HTMLElement>(PROCESS_AREA)
  const reply = [...(turn?.querySelectorAll<HTMLElement>('.v3-para') ?? [])].findLast((node) => !node.closest(PROCESS_AREA))
  // 空的结果区是 display: none，量不到位置
  const after = process?.nextElementSibling
  const node = reply ?? (after instanceof HTMLElement && after.getBoundingClientRect().height > 0 ? after : process)
  if (!turn || !node) return null
  const base = box.getBoundingClientRect().top
  const place = (target: HTMLElement): { node: HTMLElement; top: number } => ({ node: target, top: target.getBoundingClientRect().top - base })
  const anchor = place(node)
  if (anchor.top >= box.clientHeight) return null
  return process && !reply ? { ...anchor, fallback: [place(process), place(turn)] } : anchor
}

export function connectedAnchor(anchor: SettleAnchor): SettleAnchor {
  if (anchor.node.isConnected) return anchor
  const next = anchor.fallback?.find(({ node }) => node.isConnected)
  return next ? { ...anchor, ...next } : anchor
}

function settleShift(box: HTMLElement, anchor: SettleAnchor): number {
  if (!anchor.node.isConnected) return 0
  return anchor.node.getBoundingClientRect().top - box.getBoundingClientRect().top - anchor.top
}

export function keepSettleAnchor(box: HTMLElement, anchor: SettleAnchor): boolean {
  const shift = settleShift(box, anchor)
  if (Math.abs(shift) < 0.5) return false
  box.scrollTop += shift
  return true
}

function motionReduced(): boolean {
  if (document.documentElement.dataset.reduceMotion === 'true') return true
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
}

// 锚点上方、视口内及上方一屏内的兄弟元素（逐层往上直到消息流），各层互不嵌套
function precedingNodes(box: HTMLElement, from: HTMLElement): HTMLElement[] {
  const rect = box.getBoundingClientRect()
  const reach = rect.top - box.clientHeight
  const nodes: HTMLElement[] = []
  for (let node: Element | null = from; node && node !== box; node = node.parentElement) {
    for (let prev = node.previousElementSibling; prev; prev = prev.previousElementSibling) {
      if (!(prev instanceof HTMLElement)) continue
      const r = prev.getBoundingClientRect()
      if (r.height <= 0) continue
      if (r.bottom < reach) break
      if (r.top < rect.bottom) nodes.push(prev)
    }
  }
  return nodes
}

export function captureAbove(box: HTMLElement, anchor: SettleAnchor): Map<HTMLElement, number> {
  const base = box.getBoundingClientRect().top
  return new Map(precedingNodes(box, anchor.node).map((node) => [node, node.getBoundingClientRect().top - base]))
}

// 归位时长固定；超过这个距离，匀速滑完全程每 16.7ms 会超过 10px
const GLIDE_SLIDE_MAX = 180
const GLIDE_FADE_PX = 16

// 回合结束时过程区换成一行折叠行，上下内容在布局上一帧换位；按提交前的屏上位置反向补偿后匀速归位，所有元素同时到位。
// 新出现的元素（折叠行、刚显示的答复）没有旧位置，沿用紧邻其上方元素的位移。
// 位移很大时：原本就在屏上、往下移的内容整组平移（逐个决定会互相重叠）；新出现的、从视口外进来的只滑最后一小段并就地淡入。
export function glideTurnEnd(box: HTMLElement, anchor: SettleAnchor): void {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
  const host = anchor.node
  if (!host.isConnected || motionReduced() || typeof host.animate !== 'function') return
  const duration = parseDuration(getComputedStyle(document.documentElement).getPropertyValue('--dur-sheet'), 300)
  if (duration <= 0) return
  const wholeTurn = host.classList.contains('v3-msg')
  const hostShift = settleShift(box, anchor)
  const base = wholeTurn ? 0 : hostShift
  const own: HTMLElement[] = [host]
  for (let node: Element | null = host; node && !node.classList.contains('v3-msg'); node = node.parentElement) {
    for (let next = node.nextElementSibling; next; next = next.nextElementSibling) {
      if (next instanceof HTMLElement) own.push(next)
    }
  }

  const frameTop = box.getBoundingClientRect().top
  const nodes = new Set(precedingNodes(box, host))
  for (const node of anchor.above?.keys() ?? []) if (node.isConnected && !own.some((item) => item.contains(node))) nodes.add(node)
  const placed = [...nodes].map((node) => {
    const rect = node.getBoundingClientRect()
    const top = rect.top - frameTop
    const old = anchor.above?.get(node)
    return { node, top, bottom: top + rect.height, shift: old === undefined ? null : top - old }
  }).sort((a, b) => a.top - b.top)

  const far = (shift: number): boolean => Math.abs(shift) > GLIDE_SLIDE_MAX && Math.abs(shift - base) > GLIDE_SLIDE_MAX
  const slideGroup = placed.some(({ top, bottom, shift }) => shift !== null && shift > 0 && far(shift) && bottom - shift > 0 && top - shift < box.clientHeight)
  const glide = (node: HTMLElement, shift: number, fade: boolean): void => {
    const distance = fade ? base + Math.sign(shift - base) * GLIDE_FADE_PX : shift
    if (Math.abs(distance) >= 1) node.animate([{ transform: `translateY(${-distance}px)` }, { transform: 'translateY(0px)' }], { duration, easing: 'linear', composite: 'add' })
    if (fade) node.animate([{ opacity: 0, offset: 0 }], { duration, easing: 'linear' })
  }

  for (const node of own) glide(node, hostShift, far(hostShift))
  // 上方一屏内没记到旧位置的，提交前在更远处
  let shift = placed.find((item) => item.shift !== null)?.shift ?? Infinity
  for (const item of placed) {
    shift = item.shift ?? shift
    const fade = far(shift) && (item.shift === null || !slideGroup)
    if (fade && (item.bottom <= 0 || item.top >= box.clientHeight)) continue
    glide(item.node, shift, fade)
  }
}
