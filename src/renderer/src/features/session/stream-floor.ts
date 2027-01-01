import { cancelClockFrame, requestClockFrame } from '../../lib/frame-clock'
import { prefersReducedMotion } from '../../lib/reduced-motion'
import {
  clampSafeScrollTop,
  computeBottomTarget,
  decideFollow,
  distanceFromBottom,
  FOLLOW_RESUME_SLACK_PX,
  isScrollIntentKey,
  jumpThreshold,
  SCROLL_INTENT_EVENT,
  pageStep,
  shouldSnapBottom,
  stepFollowGlide,
  stepPageGlide,
  userScrollActive,
  VISIBILITY_SNAP_MS,
  wheelReachesBottom,
  type ReadingAnchor,
  type ScrollMetrics,
  type VirtualBounds
} from './scroll-follow'
import {
  captureAbove,
  connectedAnchor,
  domAnchor,
  domMetrics,
  domReadingAnchors,
  glideTurnEnd,
  keepSettleAnchor,
  readScrollSnapshot,
  readTailBottomInView,
  resolveAnchorPoint,
  restoreDomScroll,
  saveScrollSnapshot,
  settleAnchor,
  tailGap,
  tailUnmeasured,
  type SettleAnchor
} from './scroll-position'
import { holdStreamTail } from './stream-tail-hold'

const DISCLOSURE_SETTLE_MS = 280
const WIDTH_SETTLE_MS = 700
const VIRTUAL_ANCHOR_DEBOUNCE_MS = 120
const OPEN_SNAP_MS = 250
const RESTORE_MAX_FRAMES = 60
const RESTORE_MAX_MS = 600
const RESTORE_STABLE_FRAMES = 3
const RESTORE_MIN_MS = 160

export interface VirtualListPort {
  readonly scrollOffset: number
  readonly scrollSize: number
  readonly viewportSize: number
  findItemIndex(offset: number): number
  getItemOffset(index: number): number
  scrollToIndex(index: number, opts?: { align?: 'start' | 'center' | 'end' | 'nearest' }): void
}

export interface StreamFloorHost {
  getScroller: () => HTMLElement | null
  getVirtualList: () => VirtualListPort | null
  getItemIds: () => readonly string[]
  isVirtual: () => boolean
  isEmpty: () => boolean
  isRunning: () => boolean
  isHidden?: () => boolean
  now?: () => number
  onStateChange: (stick: boolean, showJump: boolean) => void
  onCancelNavigation: () => void
  onPageHideNavigation?: () => void
  onVirtualScrollTick?: (box: HTMLElement) => void
  onRequestRemount?: () => void
}

export interface StreamFloorController {
  readonly stick: boolean
  readonly showJump: boolean
  readonly settling: boolean
  setIdentity(identity: string): void
  setSettling(value: boolean): void
  setStick(value: boolean, opts?: { clearIntent?: boolean; showJump?: boolean }): void
  markUserIntent(): void
  pageBy(direction: -1 | 1, covered: number): boolean
  readMetrics(): ScrollMetrics | null
  bottomTarget(gap?: number): number | null
  clampScrollTop(top: number): number
  writeScrollTop(top: number): boolean
  followBottom(instant?: boolean): void
  snapToBottom(): void
  onDomScroll(): void
  onVirtualScroll(): void
  onVirtualResize(measuredTop?: number): void
  onTurnsRendered(): () => void
  attachNonVirtual(node: HTMLElement | null): void
  attachVirtual(active: boolean): () => void
  attachUserIntent(host: HTMLElement | null): () => void
  attachVisibility(): () => void
  syncTailHold(active: boolean): void
  releaseTailHold(): void
  captureTurnEnd(streamingId: string | undefined, running: boolean): void
  commitTurnEnd(): () => void
  restoreSession(opts: { identity: string; virtual: boolean; switchLoading: boolean }): () => void
  checkBlankVirtual(opts: { identity: string; virtual: boolean; remounts: number }): () => void
  dispose(): void
}

interface RestoreTarget {
  identity: string
  virtual: boolean
}

interface ActiveRestore extends RestoreTarget {
  cancel: () => void
}

function defaultHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}

function virtualBounds(handle: VirtualListPort | null): VirtualBounds | null {
  if (!handle || handle.viewportSize <= 0) return null
  return { scrollSize: handle.scrollSize, viewportSize: handle.viewportSize }
}

function virtualAnchorOf(handle: VirtualListPort, ids: readonly string[]): ReadingAnchor | null {
  const index = handle.findItemIndex(handle.scrollOffset)
  const id = ids[index]
  if (!id) return null
  return { turnId: id, offset: Math.max(0, handle.scrollOffset - handle.getItemOffset(index)) }
}

/**
 * 统一管理消息流托底、自动贴底跟随、回合结束归位、后台切回恢复、宽度变化锚定与尾部短暂占位。
 * 保证任何时刻只有单一写入通道修改 scrollTop，并在虚拟列表模式下绝不越过 virtua 已测总高。
 */
export function createStreamFloorController(host: StreamFloorHost): StreamFloorController {
  const now = (): number => (host.now ? host.now() : performance.now())
  const isHidden = (): boolean => (host.isHidden ? host.isHidden() : defaultHidden())

  let identity = ''
  let stick = true
  let showJump = false
  let settling = false
  let intentAt: number | null = null
  let lastMetrics: ScrollMetrics | null = null
  let readingAnchor: ReadingAnchor | null = null
  let widthWindow: { until: number; anchor: ReadingAnchor | null } | null = null
  let lastNonVirtualWidth = 0
  let lastVirtualWidth = 0
  let endedAt = 0
  let snapUntil = 0
  let seenRun: { identity: string; streamingId: string | undefined; running: boolean } = { identity: '', streamingId: undefined, running: false }
  let pendingSettle: SettleAnchor | null = null

  let glideFrame = 0
  let pageFrame = 0
  let pageRemaining = 0
  let scrollFrame = 0
  let virtualAnchorTimer: ReturnType<typeof setTimeout> | undefined
  let nonVirtualObserver: ResizeObserver | null = null
  let tailHoldCleanup: (() => void) | null = null
  let pendingVisibleRestore: RestoreTarget | null = null
  let activeRestore: ActiveRestore | null = null

  const emitState = (): void => {
    host.onStateChange(stick, showJump)
  }

  const cancelGlide = (): void => {
    if (!glideFrame) return
    cancelClockFrame(glideFrame)
    glideFrame = 0
  }

  const cancelPage = (): void => {
    pageRemaining = 0
    if (!pageFrame) return
    cancelClockFrame(pageFrame)
    pageFrame = 0
  }

  const cancelScrollFrame = (): void => {
    if (!scrollFrame) return
    cancelClockFrame(scrollFrame)
    scrollFrame = 0
  }

  const clearAnchorTimer = (): void => {
    if (virtualAnchorTimer === undefined) return
    clearTimeout(virtualAnchorTimer)
    virtualAnchorTimer = undefined
  }

  const releaseTailHold = (): void => {
    if (!tailHoldCleanup) return
    const fn = tailHoldCleanup
    tailHoldCleanup = null
    fn()
  }

  const record = (top: number, bottom: boolean, anchor: ReadingAnchor | null): void => {
    if (!identity) return
    saveScrollSnapshot(identity, { top, bottom, anchor })
  }

  const currentVirtual = (): VirtualListPort | null => (host.isVirtual() ? host.getVirtualList() : null)

  const readMetrics = (): ScrollMetrics | null => {
    const handle = currentVirtual()
    if (handle && handle.viewportSize > 0) {
      return { offset: handle.scrollOffset, size: handle.scrollSize, viewport: handle.viewportSize }
    }
    const box = host.getScroller()
    return box ? domMetrics(box) : null
  }

  const bottomTarget = (gap = 0): number | null => {
    const box = host.getScroller()
    if (!box || box.clientHeight <= 0) return null
    const handle = currentVirtual()
    if (host.isVirtual() && (!handle || handle.viewportSize <= 0)) return null
    const bounds = virtualBounds(handle)
    return computeBottomTarget({
      scrollTop: box.scrollTop,
      scrollHeight: box.scrollHeight,
      clientHeight: box.clientHeight,
      virtual: bounds,
      tailBottomInView: bounds ? readTailBottomInView(box) : null,
      gap
    })
  }

  const clampScrollTop = (top: number): number => {
    const box = host.getScroller()
    if (!box || box.clientHeight <= 0) return Math.max(0, top)
    return clampSafeScrollTop(top, box.scrollHeight, box.clientHeight, virtualBounds(currentVirtual()))
  }

  const writeScrollTop = (top: number): boolean => {
    const box = host.getScroller()
    if (!box || !box.isConnected || box.clientHeight <= 0) return false
    const safe = clampSafeScrollTop(top, box.scrollHeight, box.clientHeight, virtualBounds(currentVirtual()))
    if (Math.abs(box.scrollTop - safe) < 0.5) return false
    box.scrollTop = safe
    return true
  }

  const applyFollow = (nextStick: boolean, nextJump: boolean): void => {
    if (stick === nextStick && showJump === nextJump) return
    stick = nextStick
    showJump = nextJump
    emitState()
  }

  const setStick = (value: boolean, opts?: { clearIntent?: boolean; showJump?: boolean }): void => {
    if (opts?.clearIntent) intentAt = null
    const nextJump = opts?.showJump !== undefined ? opts.showJump : (value ? false : showJump)
    if (!value) cancelGlide()
    cancelPage()
    applyFollow(value, nextJump)
  }

  const followBottom = (instant = false): void => {
    if (!stick || settling || host.isEmpty()) return
    const box = host.getScroller()
    if (!box || !box.isConnected || box.clientHeight <= 0) return
    if (isHidden()) {
      cancelGlide()
      return
    }
    const target = bottomTarget(0)
    if (target === null) return
    const at = now()
    if (shouldSnapBottom({
      instant,
      running: host.isRunning(),
      endedAt,
      now: at,
      reducedMotion: prefersReducedMotion(),
      hidden: false,
      snapUntil
    })) {
      cancelGlide()
      writeScrollTop(target)
      return
    }
    if (target < box.scrollTop - 0.5) {
      cancelGlide()
      writeScrollTop(target)
      return
    }
    if (target - box.scrollTop <= 0.5) return
    if (glideFrame) return
    let last = at
    const step = (frameNow: number): void => {
      glideFrame = 0
      if (!stick || settling || host.isEmpty() || isHidden()) return
      const currentBox = host.getScroller()
      if (!currentBox || !currentBox.isConnected || currentBox.clientHeight <= 0) return
      const nextTarget = bottomTarget(0)
      if (nextTarget === null) return
      if (nextTarget < currentBox.scrollTop - 0.5) {
        writeScrollTop(nextTarget)
        return
      }
      if (shouldSnapBottom({
        instant: false,
        running: host.isRunning(),
        endedAt,
        now: frameNow,
        reducedMotion: prefersReducedMotion(),
        hidden: false,
        snapUntil
      })) {
        writeScrollTop(nextTarget)
        return
      }
      const { next, done } = stepFollowGlide(currentBox.scrollTop, nextTarget, frameNow - last)
      last = frameNow
      writeScrollTop(next)
      if (!done) glideFrame = requestClockFrame(step)
    }
    glideFrame = requestClockFrame(step)
  }

  const snapToBottom = (): void => {
    snapUntil = now() + OPEN_SNAP_MS
    setStick(true, { clearIntent: true, showJump: false })
    followBottom(true)
  }

  const readDomScroll = (): void => {
    const box = host.getScroller()
    if (!box || settling || isHidden()) return
    const metrics = domMetrics(box)
    const decision = decideFollow(stick, metrics, intentAt, now(), lastMetrics, jumpThreshold(host.isRunning()))
    lastMetrics = metrics
    applyFollow(decision.stick, decision.showJump)
    if (decision.repin) followBottom(false)
    const anchors = decision.stick ? null : domReadingAnchors(box)
    readingAnchor = anchors?.resize ?? null
    record(box.scrollTop, decision.stick, anchors?.snapshot ?? null)
  }

  const readVirtualScroll = (): void => {
    const handle = currentVirtual()
    if (!handle || handle.viewportSize <= 0 || settling || isHidden()) return
    const metrics: ScrollMetrics = { offset: handle.scrollOffset, size: handle.scrollSize, viewport: handle.viewportSize }
    const decision = decideFollow(stick, metrics, intentAt, now(), lastMetrics, jumpThreshold(host.isRunning()))
    lastMetrics = metrics
    applyFollow(decision.stick, decision.showJump)
    if (decision.repin) followBottom(false)
    record(handle.scrollOffset, decision.stick, decision.stick ? null : virtualAnchorOf(handle, host.getItemIds()))
    clearAnchorTimer()
    if (!decision.stick) {
      virtualAnchorTimer = setTimeout(() => {
        virtualAnchorTimer = undefined
        const currentHandle = currentVirtual()
        const box = host.getScroller()
        if (!currentHandle || !box || settling || stick || isHidden()) return
        record(currentHandle.scrollOffset, false, domAnchor(box) ?? virtualAnchorOf(currentHandle, host.getItemIds()))
      }, VIRTUAL_ANCHOR_DEBOUNCE_MS)
    }
  }

  const onDomScroll = (): void => {
    if (scrollFrame || isHidden()) return
    scrollFrame = requestClockFrame(() => {
      scrollFrame = 0
      readDomScroll()
    })
  }

  const onVirtualScroll = (): void => {
    if (scrollFrame || isHidden()) return
    scrollFrame = requestClockFrame(() => {
      scrollFrame = 0
      readVirtualScroll()
      const box = host.getScroller()
      if (box && !isHidden()) host.onVirtualScrollTick?.(box)
    })
  }

  const onVirtualResize = (measuredTop?: number): void => {
    if (settling || isHidden()) return
    const box = host.getScroller()
    if (!box || !box.isConnected || box.clientHeight <= 0) return
    const width = box.clientWidth
    const resized = lastVirtualWidth > 0 && Math.abs(width - lastVirtualWidth) > 0.5
    lastVirtualWidth = width
    if (stick) {
      followBottom(resized)
      return
    }
    if (!resized && measuredTop !== undefined && userScrollActive(intentAt, now()) && Math.abs(measuredTop - box.scrollTop) > 1) {
      writeScrollTop(measuredTop)
    }
    const metrics = readMetrics()
    if (metrics) applyFollow(false, distanceFromBottom(metrics) > jumpThreshold(host.isRunning()))
  }

  const onTurnsRendered = (): () => void => {
    if (settling || isHidden()) return () => undefined
    if (!stick) {
      const measure = (): void => {
        if (stick || isHidden()) return
        const metrics = readMetrics()
        if (metrics) applyFollow(false, distanceFromBottom(metrics) > jumpThreshold(host.isRunning()))
      }
      measure()
      let raf = requestAnimationFrame(() => { raf = requestAnimationFrame(measure) })
      return () => cancelAnimationFrame(raf)
    }
    if (userScrollActive(intentAt, now())) return () => undefined
    const box = host.getScroller()
    if (!box) return () => undefined
    if (!host.isVirtual() && host.isEmpty()) {
      box.scrollTop = 0
      return () => undefined
    }
    // 新尾行量好后 virtua 必发 onResize，那时再贴底；现在按估算高度写会先冲过头再退回来
    if (host.isVirtual() && tailUnmeasured(box)) return () => undefined
    followBottom(false)
    return () => undefined
  }

  const attachNonVirtual = (node: HTMLElement | null): void => {
    nonVirtualObserver?.disconnect()
    nonVirtualObserver = null
    if (!node) return
    const inner = node.firstElementChild
    if (!inner) return
    lastNonVirtualWidth = node.clientWidth
    const observer = new ResizeObserver(() => {
      if (settling || isHidden()) return
      const width = node.clientWidth
      const narrowed = lastNonVirtualWidth > 0 && Math.abs(width - lastNonVirtualWidth) > 0.5
      lastNonVirtualWidth = width
      if (stick) {
        if (host.isEmpty()) return
        followBottom(narrowed)
        return
      }
      applyFollow(false, distanceFromBottom(domMetrics(node)) > jumpThreshold(host.isRunning()))
      const at = now()
      const open = widthWindow
      if (narrowed) widthWindow = { until: at + WIDTH_SETTLE_MS, anchor: open && at <= open.until ? open.anchor : readingAnchor }
      const hold = widthWindow
      if (!hold || at > hold.until || !hold.anchor) return
      const anchor = hold.anchor
      if (userScrollActive(intentAt, now())) return
      const target = [...node.querySelectorAll<HTMLElement>('.v3-msg[data-turn-id]')].find((el) => el.dataset.turnId === anchor.turnId)
      if (!target) return
      const point = resolveAnchorPoint(target, anchor)
      const offset = point === null ? target.getBoundingClientRect().top - node.getBoundingClientRect().top : point - node.getBoundingClientRect().top
      const wanted = point === null ? anchor.offset : 0
      const max = Math.max(0, node.scrollHeight - node.clientHeight)
      const next = Math.min(Math.max(0, node.scrollTop + offset - wanted), max)
      const shift = next - node.scrollTop
      if (Math.abs(offset - wanted - shift) > 4 || Math.abs(shift) < 0.5) return
      node.scrollTop = next
      record(next, false, point === null ? { turnId: anchor.turnId, offset: anchor.offset } : anchor)
    })
    observer.observe(inner, { box: 'border-box' })
    observer.observe(node)
    nonVirtualObserver = observer
  }

  const attachVirtual = (active: boolean): () => void => {
    if (!active) return () => undefined
    const root = host.getScroller()
    if (!root) return () => undefined
    lastVirtualWidth = root.clientWidth
    const observer = new ResizeObserver(() => {
      if (settling || isHidden()) return
      const width = root.clientWidth
      const resized = lastVirtualWidth > 0 && Math.abs(width - lastVirtualWidth) > 0.5
      lastVirtualWidth = width
      if (stick) followBottom(resized)
    })
    observer.observe(root)
    return () => observer.disconnect()
  }

  const markUserIntent = (): void => {
    cancelPage()
    host.onCancelNavigation()
    intentAt = now()
    if (stick) setStick(false)
  }

  // 按剩余距离走而不是奔着固定位置：虚拟列表量出新行高会改 scrollTop，固定目标会因此走多或走少
  const pageBy = (direction: -1 | 1, covered: number): boolean => {
    const box = host.getScroller()
    if (!box || settling || isHidden() || box.clientHeight <= 0) return false
    const pending = Math.sign(pageRemaining) === direction ? pageRemaining : 0
    const top = box.scrollTop
    const distance = clampScrollTop(top + pending + direction * pageStep(box.clientHeight, covered)) - top
    if (Math.abs(distance) < 1) return false
    markUserIntent()
    if (prefersReducedMotion()) {
      writeScrollTop(top + distance)
      return true
    }
    pageRemaining = distance
    let last = now()
    const step = (frameNow: number): void => {
      pageFrame = 0
      const current = host.getScroller()
      if (!current || !current.isConnected || settling || isHidden()) {
        pageRemaining = 0
        return
      }
      const move = stepPageGlide(pageRemaining, frameNow - last)
      last = frameNow
      intentAt = now()
      if (!writeScrollTop(current.scrollTop + move)) {
        pageRemaining = 0
        return
      }
      pageRemaining -= move
      if (Math.abs(pageRemaining) >= 0.5) pageFrame = requestClockFrame(step)
      else pageRemaining = 0
    }
    pageFrame = requestClockFrame(step)
    return true
  }

  const attachUserIntent = (container: HTMLElement | null): () => void => {
    if (!container) return () => undefined
    let disclosureTimer: ReturnType<typeof setTimeout> | undefined
    let pressedWhileStuck = false

    const togglesDisclosure = (target: EventTarget | null): boolean =>
      target instanceof Element && !!target.closest('[aria-expanded]')

    const resumeIfNear = (): void => {
      const metrics = readMetrics()
      if (!metrics || stick || distanceFromBottom(metrics) > FOLLOW_RESUME_SLACK_PX) return
      setStick(true, { clearIntent: true, showJump: false })
    }

    const holdForDisclosure = (): void => {
      host.onCancelNavigation()
      if (!stick) return
      setStick(false)
      clearTimeout(disclosureTimer)
      disclosureTimer = setTimeout(resumeIfNear, DISCLOSURE_SETTLE_MS)
    }

    const onWheel = (event: WheelEvent): void => {
      const metrics = readMetrics()
      if (event.deltaY < 0 && metrics && metrics.size <= metrics.viewport + 1) return
      if (metrics && wheelReachesBottom(metrics, event.deltaY, event.deltaMode)) {
        host.onCancelNavigation()
        setStick(true, { clearIntent: true, showJump: false })
      } else markUserIntent()
    }

    const onPointerDown = (event: PointerEvent): void => {
      pressedWhileStuck = false
      if (togglesDisclosure(event.target)) return holdForDisclosure()
      if (event.target instanceof Element && event.target.closest('a, button, input, textarea, select, [role="button"], [role="link"], [contenteditable="true"]')) return
      pressedWhileStuck = stick && event.target instanceof Element && !!event.target.closest('.v3-msg')
      markUserIntent()
    }

    const onPointerUp = (event: PointerEvent): void => {
      const plainClick = pressedWhileStuck && (window.getSelection()?.isCollapsed ?? true)
      pressedWhileStuck = false
      if (togglesDisclosure(event.target)) return
      if (plainClick) return resumeIfNear()
      const metrics = readMetrics()
      if (!metrics || stick || distanceFromBottom(metrics) > 1) return
      intentAt = now()
      setStick(true, { showJump: false })
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.target instanceof Element && event.target.closest('.v3-rail')) return
      if ((event.key === 'Enter' || event.key === ' ') && togglesDisclosure(event.target)) holdForDisclosure()
      else if (isScrollIntentKey(event.key)) markUserIntent()
    }

    const onFocusIn = (event: FocusEvent): void => {
      const target = event.target
      if (!(target instanceof Element) || !target.closest('.v3-stream') || !target.matches(':focus-visible')) return
      host.onCancelNavigation()
      if (stick) setStick(false)
    }

    const options: AddEventListenerOptions = { passive: true, capture: true }
    container.addEventListener('wheel', onWheel, options)
    container.addEventListener('touchmove', markUserIntent, options)
    container.addEventListener('pointerdown', onPointerDown, options)
    container.addEventListener('pointerup', onPointerUp, options)
    container.addEventListener('keydown', onKeyDown, options)
    container.addEventListener('focusin', onFocusIn, options)
    container.addEventListener(SCROLL_INTENT_EVENT, markUserIntent, options)
    return () => {
      clearTimeout(disclosureTimer)
      container.removeEventListener('wheel', onWheel, options)
      container.removeEventListener('touchmove', markUserIntent, options)
      container.removeEventListener('pointerdown', onPointerDown, options)
      container.removeEventListener('pointerup', onPointerUp, options)
      container.removeEventListener('keydown', onKeyDown, options)
      container.removeEventListener('focusin', onFocusIn, options)
      container.removeEventListener(SCROLL_INTENT_EVENT, markUserIntent, options)
    }
  }

  const syncTailHold = (active: boolean): void => {
    releaseTailHold()
    const scroller = host.getScroller()
    if (!active || stick || !scroller || isHidden()) return
    const virtual = host.isVirtual()
    tailHoldCleanup = holdStreamTail(
      scroller,
      () => scroller.querySelector<HTMLElement>(virtual ? '.v3-stream-row--tail' : '.v3-stream-inner'),
      now
    )
  }

  const captureTurnEnd = (streamingId: string | undefined, running: boolean): void => {
    const prev = seenRun
    if (prev.identity !== identity) {
      endedAt = 0
      pendingSettle = null
      seenRun = { identity, streamingId, running }
      return
    }
    const ended = (prev.streamingId && !streamingId) || (prev.running && !running)
    if (prev.running && !running) endedAt = isHidden() ? 0 : now()
    if (ended) {
      if (isHidden()) {
        pendingSettle = null
      } else {
        const box = host.getScroller()
        if (box && box.clientHeight > 0) {
          const anchor = settleAnchor(box, stick)
          pendingSettle = anchor && { ...anchor, tailGap: tailGap(box), above: captureAbove(box, anchor) }
        }
      }
    }
    seenRun = { identity, streamingId, running }
  }

  const commitTurnEnd = (): () => void => {
    // 先释放流式占位，再结算回合折叠位移，避免清理 minHeight 时二次跳动
    if (!host.isRunning()) releaseTailHold()
    const anchor = pendingSettle && connectedAnchor(pendingSettle)
    pendingSettle = null
    const box = host.getScroller()
    if (!anchor || !box || isHidden()) return () => undefined
    if (stick) {
      // 按估算位置算出的归位位移是错的，滑动时会和新答复叠在一起
      if (host.isVirtual() && tailUnmeasured(box)) return () => undefined
      if (!userScrollActive(intentAt, now())) {
        const target = bottomTarget(anchor.tailGap ?? 0)
        if (target !== null) {
          cancelGlide()
          writeScrollTop(target)
        }
      }
      glideTurnEnd(box, anchor)
      return () => undefined
    }
    keepSettleAnchor(box, anchor)
    glideTurnEnd(box, anchor)
    const settled = box.scrollTop
    const raf = requestAnimationFrame(() => {
      if (stick || isHidden() || Math.abs(box.scrollTop - settled) > 1) return
      keepSettleAnchor(box, anchor)
    })
    return () => cancelAnimationFrame(raf)
  }

  const pinBottomNow = (): void => {
    const target = bottomTarget(0)
    if (target === null) return
    cancelGlide()
    writeScrollTop(target)
  }

  const openVirtualAtBottom = (): void => {
    const handle = currentVirtual()
    const count = host.getItemIds().length
    if (!handle || count <= 0) return
    if (host.isRunning()) {
      pinBottomNow()
    } else {
      handle.scrollToIndex(count - 1, { align: 'end' })
    }
  }

  const suspendRestore = (): void => {
    const run = activeRestore
    if (!run) return
    run.cancel()
    settling = false
    pendingVisibleRestore = { identity: run.identity, virtual: run.virtual }
  }

  const runSessionRestore = (targetIdentity: string, virtual: boolean): () => void => {
    const snap = readScrollSnapshot(targetIdentity)
    const bottom = !snap || snap.bottom
    intentAt = null
    cancelGlide()
    applyFollow(bottom, false)
    if (bottom) snapUntil = Math.max(snapUntil, now() + OPEN_SNAP_MS)

    if (isHidden()) {
      // 切到后台时 rAF 暂停，记下待恢复标记，等窗口回到前台再一次性到位，避免 settling 长期锁死
      settling = false
      pendingVisibleRestore = { identity: targetIdentity, virtual }
      return () => undefined
    }

    pendingVisibleRestore = null
    settling = true
    let raf = 0
    let settleRaf = 0
    const run: ActiveRestore = {
      identity: targetIdentity,
      virtual,
      cancel: () => {
        cancelAnimationFrame(raf)
        cancelAnimationFrame(settleRaf)
        if (activeRestore === run) activeRestore = null
      }
    }
    const finish = (): void => {
      if (activeRestore === run) activeRestore = null
      settling = false
    }
    activeRestore = run
    if (virtual && bottom) openVirtualAtBottom()
    raf = requestAnimationFrame(() => {
      if (isHidden()) return suspendRestore()
      const anchor = snap?.anchor ?? null
      const box = host.getScroller()
      if (virtual) {
        const handle = currentVirtual()
        const ids = host.getItemIds()
        const index = anchor ? ids.indexOf(anchor.turnId) : -1
        if (bottom) {
          if (handle && handle.scrollSize - handle.scrollOffset - handle.viewportSize > 1) openVirtualAtBottom()
          else pinBottomNow()
        } else if (anchor && index >= 0 && handle && box) {
          writeScrollTop(handle.getItemOffset(index) + anchor.offset)
        } else if (snap && box) {
          writeScrollTop(snap.top)
        }
        if (!bottom && handle && handle.viewportSize > 0) {
          applyFollow(false, distanceFromBottom({ offset: handle.scrollOffset, size: handle.scrollSize, viewport: handle.viewportSize }) > jumpThreshold(host.isRunning()))
        }
      } else if (box) {
        if (host.isEmpty()) box.scrollTop = 0
        else restoreDomScroll(box, snap)
        if (!bottom) applyFollow(false, distanceFromBottom(domMetrics(box)) > jumpThreshold(host.isRunning()))
      }
      if (virtual && !bottom && snap) {
        const started = now()
        let frames = 0
        let stable = 0
        const restore = (): void => {
          if (isHidden()) return suspendRestore()
          if (userScrollActive(intentAt, now())) return finish()
          const currentBox = host.getScroller()
          if (currentBox) {
            const previous = currentBox.scrollTop
            restoreDomScroll(currentBox, snap)
            const clamped = clampScrollTop(currentBox.scrollTop)
            if (Math.abs(currentBox.scrollTop - clamped) > 0.5) currentBox.scrollTop = clamped
            const shift = Math.abs(previous - currentBox.scrollTop)
            stable = shift <= 0.5 ? stable + 1 : 0
          }
          const elapsed = now() - started
          if (++frames >= RESTORE_MAX_FRAMES || elapsed > RESTORE_MAX_MS || (stable >= RESTORE_STABLE_FRAMES && elapsed >= RESTORE_MIN_MS)) {
            finish()
          } else {
            settleRaf = requestAnimationFrame(restore)
          }
        }
        settleRaf = requestAnimationFrame(restore)
      } else {
        finish()
        if (bottom) pinBottomNow()
      }
    })
    return run.cancel
  }

  const restoreSession = (opts: { identity: string; virtual: boolean; switchLoading: boolean }): () => void => {
    // 切换占位会把复用的滚动容器压回顶部，加载期间保护原会话阅读位置
    activeRestore?.cancel()
    settling = opts.switchLoading
    if (!opts.identity || opts.switchLoading) return () => undefined
    return runSessionRestore(opts.identity, opts.virtual)
  }

  const checkBlankVirtual = (opts: { identity: string; virtual: boolean; remounts: number }): () => void => {
    if (!opts.virtual) return () => undefined
    let frames = 0
    let raf = 0
    const tick = (): void => {
      if (isHidden()) return
      const box = host.getScroller()
      const handle = currentVirtual()
      const count = host.getItemIds().length
      if (box && box.clientHeight > 0 && count > 0) {
        // 先检查是否因为外部把 scrollTop 推过了 virtua.scrollSize 导致空白，若是则夹回而不重挂
        if (handle && handle.viewportSize > 0 && box.scrollTop >= handle.scrollSize) {
          writeScrollTop(Math.max(0, handle.scrollSize - handle.viewportSize))
        } else if (box.scrollHeight <= box.clientHeight + 1 && opts.remounts < 3) {
          host.onRequestRemount?.()
          return
        }
      }
      if (++frames < 20) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }

  const attachVisibility = (): () => void => {
    if (typeof document === 'undefined') return () => undefined
    let resumeRaf = 0

    const onVisibility = (): void => {
      cancelAnimationFrame(resumeRaf)
      resumeRaf = 0

      if (isHidden()) {
        suspendRestore()
        cancelGlide()
        cancelScrollFrame()
        clearAnchorTimer()
        releaseTailHold()
        pendingSettle = null
        host.onPageHideNavigation?.()
        return
      }

      snapUntil = now() + VISIBILITY_SNAP_MS
      if (pendingVisibleRestore && pendingVisibleRestore.identity === identity) {
        const pending = pendingVisibleRestore
        pendingVisibleRestore = null
        runSessionRestore(pending.identity, pending.virtual)
        return
      }

      if (stick && !settling && !host.isEmpty()) {
        followBottom(true)
        resumeRaf = requestAnimationFrame(() => {
          resumeRaf = 0
          if (stick && !settling && !isHidden() && !host.isEmpty()) followBottom(true)
        })
      } else if (!stick && !settling) {
        syncTailHold(host.isRunning())
        const metrics = readMetrics()
        if (metrics) applyFollow(false, distanceFromBottom(metrics) > jumpThreshold(host.isRunning()))
      }
    }

    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelAnimationFrame(resumeRaf)
      activeRestore?.cancel()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }

  const dispose = (): void => {
    cancelGlide()
    cancelPage()
    cancelScrollFrame()
    clearAnchorTimer()
    releaseTailHold()
    nonVirtualObserver?.disconnect()
    nonVirtualObserver = null
  }

  return {
    get stick() { return stick },
    get showJump() { return showJump },
    get settling() { return settling },
    setIdentity(next: string) {
      if (identity === next) return
      cancelPage()
      identity = next
      lastMetrics = null
      readingAnchor = null
      widthWindow = null
      pendingSettle = null
      pendingVisibleRestore = null
      endedAt = 0
      snapUntil = 0
      cancelGlide()
      cancelScrollFrame()
      clearAnchorTimer()
      releaseTailHold()
    },
    setSettling(value: boolean) { settling = value },
    setStick,
    markUserIntent,
    pageBy,
    readMetrics,
    bottomTarget,
    clampScrollTop,
    writeScrollTop,
    followBottom,
    snapToBottom,
    onDomScroll,
    onVirtualScroll,
    onVirtualResize,
    onTurnsRendered,
    attachNonVirtual,
    attachVirtual,
    attachUserIntent,
    attachVisibility,
    syncTailHold,
    releaseTailHold,
    captureTurnEnd,
    commitTurnEnd,
    restoreSession,
    checkBlankVirtual,
    dispose
  }
}
