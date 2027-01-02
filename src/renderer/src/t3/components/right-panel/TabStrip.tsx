import { ChevronDown, Plus } from '../../../ui/icons'
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { useOptionalT } from '@/i18n'
import { Kbd, ScrollArea, StatusDot } from '../../../ui'
import { Button as CossButton } from '../../../ui-coss/button'
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from '../../../ui-coss/menu'
import { cx } from '@/ui/cx'
import {
  type LauncherAction,
  surfaceShortcutActionForKey
} from './Launcher'
import { launcherSections } from './model'
import { SurfaceIcon, TabChip, type TabSurface } from './TabChip'
import { availableTabStripRoom, compactActiveRoom, shouldEnterCompact, shouldExitCompact, type CompactTabState } from './tab-strip-compact'
import './TabStrip.css'

const TAB_SCROLL_EDGE_TOLERANCE = 1
const TAB_DRAG_THRESHOLD = 4

function tabScrollViewport(root: HTMLDivElement | null): HTMLDivElement | null {
  return root?.querySelector<HTMLDivElement>('[data-slot="scroll-area-viewport"]') ?? null
}

function chipsOf(root: HTMLDivElement | null): HTMLElement[] {
  return [...(root?.querySelectorAll<HTMLElement>('[data-tab-id]') ?? [])]
}

function revealActiveChip(viewport: HTMLDivElement | null): void {
  const active = viewport?.querySelector<HTMLElement>('[data-tab-id][data-active-tab="true"]')
  if (!viewport || !active) return
  const chips = [...viewport.querySelectorAll<HTMLElement>('[data-tab-id]')]
  if (chips[0] === active) {
    viewport.scrollLeft = 0
    return
  }
  if (chips[chips.length - 1] === active) {
    viewport.scrollLeft = viewport.scrollWidth
    return
  }
  const style = getComputedStyle(viewport)
  const padStart = parseFloat(style.scrollPaddingInlineStart) || 0
  const padEnd = parseFloat(style.scrollPaddingInlineEnd) || 0
  const box = viewport.getBoundingClientRect()
  const rect = active.getBoundingClientRect()
  const start = rect.left - box.left + viewport.scrollLeft
  const end = start + rect.width
  if (rect.width + padStart + padEnd > viewport.clientWidth) {
    viewport.scrollLeft = Math.max(0, start - (viewport.clientWidth - rect.width) / 2)
    return
  }
  if (start - padStart < viewport.scrollLeft) viewport.scrollLeft = Math.max(0, start - padStart)
  else if (end + padEnd > viewport.scrollLeft + viewport.clientWidth) viewport.scrollLeft = end + padEnd - viewport.clientWidth
}

function fadeSizeOf(viewport: HTMLElement): number {
  const raw = getComputedStyle(viewport).getPropertyValue('--fade-size').trim()
  const value = parseFloat(raw)
  if (!Number.isFinite(value)) return 0
  if (raw.endsWith('rem')) return value * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16)
  return value
}

function labelButtonOf(chip: HTMLElement | null | undefined): HTMLButtonElement | null {
  return chip?.querySelector<HTMLButtonElement>('button[role="tab"]') ?? null
}

interface TabScrollState {
  hasOverflow: boolean
  canScrollLeft: boolean
  canScrollRight: boolean
}

const NO_OVERFLOW: TabScrollState = { hasOverflow: false, canScrollLeft: false, canScrollRight: false }

export interface TabStripProps {
  /** 同屏有好几条标签条时区分元素 id */
  idPrefix?: string
  tabs: readonly TabSurface[]
  activeId: string | null
  actions: readonly LauncherAction[]
  showAdd?: boolean
  addMenuOpen?: boolean
  onAddMenuOpenChange?: (open: boolean) => void
  addLabel?: string
  listLabel?: string
  className?: string
  onActivate: (id: string) => void
  onClose: (id: string) => void
  onCloseOthers?: (id: string) => void
  onCloseAll?: () => void
  onContextMenu: (id: string, anchor: HTMLElement) => void
  onMove?: (id: string, toIndex: number) => void
  onDragOut?: (id: string, start: { button: number; pointerId: number; clientX: number; clientY: number }) => void
}

const TAB_DRAG_OUT_PX = 12

function AddSurfaceMenuAction(props: { action: LauncherAction }) {
  const { action } = props
  return (
    <MenuItem
      id={action.kind}
      icon={action.icon}
      disabled={!action.available}
      shortcut={<Kbd>{action.shortcut}</Kbd>}
      aria-keyshortcuts={action.shortcut}
      onClick={action.onPick}
    >
      {action.label}
    </MenuItem>
  )
}

export function TabStrip(props: TabStripProps) {
  const t = useOptionalT()
  const rootRef = useRef<HTMLDivElement | null>(null)
  const stripRef = useRef<HTMLDivElement | null>(null)
  const [scroll, setScroll] = useState<TabScrollState>(NO_OVERFLOW)
  const [addMenuInternalOpen, setAddMenuInternalOpen] = useState(false)
  const addMenuOpen = props.addMenuOpen ?? addMenuInternalOpen
  const setAddMenuOpen = props.onAddMenuOpenChange ?? setAddMenuInternalOpen
  const [drag, setDrag] = useState<{ id: string; offsetX: number } | null>(null)
  const dragCleanupRef = useRef<(() => void) | null>(null)
  const compactRef = useRef<CompactTabState>({ on: false, need: 0 })
  const [compact, setCompact] = useState(false)
  const tabsKey = props.tabs.map((surface) => `${surface.id}\u001f${surface.label}`).join('\u001e')

  useEffect(() => () => dragCleanupRef.current?.(), [])

  const measureAvailableRoom = useCallback((strip: HTMLDivElement, viewport: HTMLDivElement): number => {
    const style = getComputedStyle(strip)
    const padInline = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0)
    const gap = parseFloat(style.columnGap || style.gap) || 0
    const add = strip.querySelector<HTMLElement>('.t3-tab-strip__add')
    const addWidth = add ? Math.ceil(add.getBoundingClientRect().width) : 0
    const scrollRoot = rootRef.current
    const scrollChrome = scrollRoot ? Math.max(0, scrollRoot.offsetWidth - viewport.clientWidth) : 0
    return availableTabStripRoom({
      stripClientWidth: strip.clientWidth,
      stripPaddingInline: padInline,
      gap,
      addWidth,
      scrollChrome
    })
  }, [])

  const updateScrollState = useCallback(
    (viewport: HTMLDivElement) => {
      const strip = stripRef.current ?? rootRef.current?.closest<HTMLDivElement>('.t3-tab-strip') ?? null
      const state = compactRef.current
      let expandedFits = false
      if (strip && strip.clientWidth > 0) {
        const availableRoom = measureAvailableRoom(strip, viewport)
        if (
          shouldEnterCompact(state, {
            stripWidth: strip.clientWidth,
            viewportWidth: viewport.clientWidth,
            scrollWidth: viewport.scrollWidth,
            availableRoom,
            tolerance: TAB_SCROLL_EDGE_TOLERANCE
          })
        ) {
          state.on = true
          state.need = viewport.scrollWidth
          strip.setAttribute('data-compact', '')
        } else if (
          shouldExitCompact(state, {
            stripWidth: strip.clientWidth,
            viewportWidth: viewport.clientWidth,
            scrollWidth: viewport.scrollWidth,
            availableRoom
          })
        ) {
          strip.removeAttribute('data-compact')
          strip.style.removeProperty('--t3-tab-room')
          const expandedNeed = viewport.scrollWidth
          if (expandedNeed > availableRoom + TAB_SCROLL_EDGE_TOLERANCE) {
            state.need = expandedNeed
            strip.setAttribute('data-compact', '')
          } else {
            state.on = false
            state.need = 0
            expandedFits = true
          }
        }
        setCompact(state.on)
      }
      const chips = [...viewport.querySelectorAll<HTMLElement>('[data-tab-id]')]
      const activeIndex = chips.findIndex((chip) => chip.dataset.activeTab === 'true')
      let roomFits = false
      if (strip && state.on) {
        const widths = chips.map((chip) => chip.getBoundingClientRect().width)
        const gap = parseFloat(getComputedStyle(chips[0]?.parentElement ?? viewport).columnGap) || 0
        const idle = widths.filter((_, index) => index !== activeIndex)
        // 首尾标签滚到尽头时那一侧没有渐隐，少扣一份
        const fadedSides = activeIndex < 0 ? 2 : (activeIndex === 0 ? 0 : 1) + (activeIndex === chips.length - 1 ? 0 : 1)
        const active = compactActiveRoom({
          availableRoom: measureAvailableRoom(strip, viewport),
          idleWidth: idle.reduce((sum, width) => sum + width + gap, 0),
          neighborWidth: (idle[0] ?? 0) + gap,
          viewportWidth: viewport.clientWidth,
          fadeWidth: fadedSides * fadeSizeOf(viewport)
        })
        strip.style.setProperty('--t3-tab-room', `${active.room}px`)
        // 「全部标签」按钮还占着位置时量出来仍会溢出，按算出来的宽度收掉它
        roomFits = active.fits && activeIndex >= 0
      } else strip?.style.removeProperty('--t3-tab-room')
      const hasOverflow = !expandedFits && !roomFits && viewport.scrollWidth - viewport.clientWidth > TAB_SCROLL_EDGE_TOLERANCE
      const canScrollLeft = hasOverflow && viewport.scrollLeft > TAB_SCROLL_EDGE_TOLERANCE
      const canScrollRight =
        hasOverflow &&
        viewport.scrollLeft + viewport.clientWidth < viewport.scrollWidth - TAB_SCROLL_EDGE_TOLERANCE
      setScroll((current) =>
        current.hasOverflow === hasOverflow &&
        current.canScrollLeft === canScrollLeft &&
        current.canScrollRight === canScrollRight
          ? current
          : { hasOverflow, canScrollLeft, canScrollRight }
      )
    },
    [measureAvailableRoom]
  )

  const attachTabList = useCallback(
    (root: HTMLDivElement | null) => {
      rootRef.current = root
      const viewport = tabScrollViewport(root)
      if (!viewport) return

      const update = () => updateScrollState(viewport)
      const handleWheel = (event: WheelEvent) => {
        if (event.ctrlKey) return
        let delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
        if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) delta *= 16
        if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) delta *= viewport.clientWidth
        if (delta === 0) return
        const previousScrollLeft = viewport.scrollLeft
        viewport.scrollLeft += delta
        if (viewport.scrollLeft === previousScrollLeft) return
        event.preventDefault()
        update()
      }

      const content = viewport.firstElementChild
      const strip = stripRef.current ?? root?.closest<HTMLDivElement>('.t3-tab-strip') ?? null
      const observer = new ResizeObserver(() => {
        update()
        revealActiveChip(viewport)
      })
      if (strip) observer.observe(strip)
      observer.observe(viewport)
      if (content) observer.observe(content)
      viewport.addEventListener('scroll', update, { passive: true })
      viewport.addEventListener('wheel', handleWheel, { passive: false })
      update()

      return () => {
        rootRef.current = null
        observer.disconnect()
        viewport.removeEventListener('scroll', update)
        viewport.removeEventListener('wheel', handleWheel)
      }
    },
    [updateScrollState]
  )

  useLayoutEffect(() => {
    const strip = stripRef.current ?? rootRef.current?.closest<HTMLDivElement>('.t3-tab-strip') ?? null
    compactRef.current = { on: false, need: 0 }
    strip?.removeAttribute('data-compact')
    strip?.style.removeProperty('--t3-tab-room')
    const viewport = tabScrollViewport(rootRef.current)
    if (viewport) updateScrollState(viewport)
    else setCompact(false)
  }, [tabsKey, props.showAdd, updateScrollState])

  useEffect(() => {
    const viewport = tabScrollViewport(rootRef.current)
    if (viewport) updateScrollState(viewport)
    if (!props.activeId || !scroll.hasOverflow) return
    revealActiveChip(viewport)
  }, [props.activeId, scroll.hasOverflow, tabsKey, updateScrollState])

  const focusTabAt = (index: number) => {
    const chips = chipsOf(rootRef.current)
    if (!chips.length) return
    const target = chips[(index + chips.length) % chips.length]
    labelButtonOf(target)?.focus()
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented) return
    const chip = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-tab-id]') : null
    const chips = chipsOf(rootRef.current)
    const index = chip ? chips.indexOf(chip) : -1
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      if (event.ctrlKey || event.metaKey || event.altKey || index < 0) return
      event.preventDefault()
      focusTabAt(index + (event.key === 'ArrowRight' ? 1 : -1))
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      if (event.ctrlKey || event.metaKey || event.altKey) return
      event.preventDefault()
      focusTabAt(event.key === 'Home' ? 0 : chips.length - 1)
      return
    }
    if (!chip) return
    const id = chip.dataset.tabId
    if (!id) return
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'w') {
      event.preventDefault()
      props.onClose(id)
      return
    }
    if (event.key === 'Delete') {
      event.preventDefault()
      props.onClose(id)
      return
    }
    if (event.key === 'F10' && event.shiftKey) {
      event.preventDefault()
      props.onContextMenu(id, chip)
      return
    }
    if (event.key === 'ContextMenu') {
      event.preventDefault()
      props.onContextMenu(id, chip)
    }
  }

  const onChipPointerDown = (surface: TabSurface) => (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!props.onMove || event.button !== 0) return
    if (event.target instanceof Element && event.target.closest('button[aria-label]')) return
    const chip = event.currentTarget
    const startX = event.clientX
    let moved = false

    const strip = (stripRef.current ?? rootRef.current)?.getBoundingClientRect() ?? null
    const handleMove = (moveEvent: globalThis.PointerEvent) => {
      if (
        props.onDragOut &&
        strip &&
        (moveEvent.clientY < strip.top - TAB_DRAG_OUT_PX ||
          moveEvent.clientY > strip.bottom + TAB_DRAG_OUT_PX ||
          moveEvent.clientX < strip.left - TAB_DRAG_OUT_PX ||
          moveEvent.clientX > strip.right + TAB_DRAG_OUT_PX)
      ) {
        stop()
        setDrag(null)
        props.onDragOut(surface.id, { button: 0, pointerId: moveEvent.pointerId, clientX: moveEvent.clientX, clientY: moveEvent.clientY })
        return
      }
      const offsetX = moveEvent.clientX - startX
      if (!moved && Math.abs(offsetX) < TAB_DRAG_THRESHOLD) return
      moved = true
      setDrag({ id: surface.id, offsetX })
    }

    const stop = () => {
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleUp)
      window.removeEventListener('pointercancel', stop)
      dragCleanupRef.current = null
    }

    const handleUp = () => {
      stop()
      if (!moved) {
        setDrag(null)
        return
      }

      const root = rootRef.current
      const dragged = chip.getBoundingClientRect()
      const draggedCentre = dragged.left + dragged.width / 2
      const others = chipsOf(root).filter((entry) => entry.dataset.tabId !== surface.id)
      const toIndex = others.reduce((count, entry) => {
        const rect = entry.getBoundingClientRect()
        return count + (draggedCentre > rect.left + rect.width / 2 ? 1 : 0)
      }, 0)
      setDrag(null)
      props.onMove?.(surface.id, toIndex)
    }

    dragCleanupRef.current = stop
    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleUp)
    window.addEventListener('pointercancel', stop)
  }

  const closeLabelOf = (surface: TabSurface) =>
    t('panel.t3.closeTab', { name: surface.label })

  const handleAddMenuKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const action = surfaceShortcutActionForKey(props.actions, event)
    if (!action) return
    event.preventDefault()
    event.stopPropagation()
    setAddMenuOpen(false)
    action.onPick()
  })

  useEffect(() => {
    if (!addMenuOpen) return undefined
    const handler = (event: KeyboardEvent) => handleAddMenuKeyDown(event)
    document.addEventListener('keydown', handler, true)
    return () => document.removeEventListener('keydown', handler, true)
  }, [addMenuOpen])

  return (
    <div ref={stripRef} className={cx('t3-tab-strip', props.className)}>
      <ScrollArea
        ref={attachTabList}
        hideScrollbars
        fade
        className="t3-tab-strip__scroll"
        data-right-panel-tab-list
      >
        <div className="t3-tab-strip__track">
          <div
            role="tablist"
            aria-label={props.listLabel ?? t('panel.t3.tabs')}
            className="t3-tab-strip__tabs"
            onKeyDown={onKeyDown}
          >
            {props.tabs.map((surface) => (
              <TabChip
                key={surface.id}
                surface={surface}
                active={surface.id === props.activeId}
                compact={compact}
                focusable={props.tabs.some((tab) => tab.id === props.activeId) ? surface.id === props.activeId : surface.id === props.tabs[0]?.id}
                idPrefix={props.idPrefix}
                controls={`${props.idPrefix ?? ''}rp-surface-${surface.panelId ?? surface.id}`}
                closeLabel={closeLabelOf(surface)}
                dragging={drag?.id === surface.id}
                offsetX={drag?.id === surface.id ? drag.offsetX : 0}
                onActivate={() => props.onActivate(surface.id)}
                onClose={() => props.onClose(surface.id)}
                onContextMenu={(anchor) => props.onContextMenu(surface.id, anchor)}
                onPointerDown={onChipPointerDown(surface)}
              />
            ))}
          </div>
        </div>
      </ScrollArea>
      {scroll.hasOverflow ? (
        <Menu>
          <MenuTrigger
            render={
              <CossButton
                data-t3-btn
                variant="ghost"
                size="xs"
                aria-label={t('panel.t3.allTabs', { count: props.tabs.length })}
                className="t3-tab-strip__all"
                data-testid="rp-all-tabs"
              />
            }
          >
            {props.tabs.length}
            <ChevronDown size={12} className="size-3" />
          </MenuTrigger>
          <MenuPopup align="end" sideOffset={6} aria-label={t('panel.t3.allTabs', { count: props.tabs.length })}>
            <MenuRadioGroup value={props.activeId ?? null} onValueChange={(id: string) => props.onActivate(id)}>
              {props.tabs.map((surface) => (
                <MenuRadioItem
                  key={surface.id}
                  id={surface.id}
                  value={surface.id}
                  icon={<SurfaceIcon surface={surface} />}
                  trailingValue={surface.badge === 'pending' ? <StatusDot kind="running" /> : undefined}
                >
                  {surface.label}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
            {props.onCloseOthers || props.onCloseAll ? <MenuSeparator /> : null}
            {props.onCloseOthers && props.activeId ? (
              <MenuItem id="close-others" disabled={props.tabs.length <= 1} data-testid="rp-all-tabs-close-others" onClick={() => props.onCloseOthers?.(props.activeId!)}>
                {t('panel.t3.closeOthers')}
              </MenuItem>
            ) : null}
            {props.onCloseAll ? (
              <MenuItem id="close-all" data-testid="rp-all-tabs-close-all" onClick={() => props.onCloseAll?.()}>
                {t('panel.t3.closeAll')}
              </MenuItem>
            ) : null}
          </MenuPopup>
        </Menu>
      ) : null}
      {props.showAdd === false ? null : (
        <Menu open={addMenuOpen} onOpenChange={setAddMenuOpen}>
          <MenuTrigger
            render={
              <CossButton
                data-t3-btn
                variant="ghost"
                size="icon-xs"
                aria-label={props.addLabel ?? t('panel.t3.addSurface')}
                className="t3-tab-strip__add"
                data-testid="rp-new-tab"
              />
            }
          >
            <Plus size={14} className="size-3.5" />
          </MenuTrigger>
          <MenuPopup align="start" sideOffset={6} fullHeight aria-label={props.addLabel ?? t('panel.t3.addSurface')}>
            {launcherSections(props.actions).map((section, index) =>
              section.reason === null ? (
                section.actions.map((action) => <AddSurfaceMenuAction key={action.kind} action={action} />)
              ) : (
                <MenuGroup key={`off:${index}`}>
                  {section.reason ? <MenuGroupLabel>{section.reason}</MenuGroupLabel> : null}
                  {section.actions.map((action) => <AddSurfaceMenuAction key={action.kind} action={action} />)}
                </MenuGroup>
              )
            )}
          </MenuPopup>
        </Menu>
      )}
    </div>
  )
}
