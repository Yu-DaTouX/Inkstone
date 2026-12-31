import {
  forwardRef,
  useEffect,
  useId,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode
} from 'react'
import { Dialog as DialogPrimitive } from '@base-ui/react/dialog'
import { Search, SearchX, X } from './icons'
import { popModal, pushModal, useModalsAbove } from '../lib/modalLayer'
import { useOptionalT } from '../i18n'
import { cx } from './cx'
import { IconButton } from './IconButton'
import { Kbd } from './Badge'

const NARROW_QUERY = '(max-width: 767px)'

function ModalLayerToken({ token }: { token: symbol }): null {
  useEffect(() => {
    pushModal(token)
    return () => popModal(token)
  }, [token])
  return null
}

export function useSettingsNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia(NARROW_QUERY).matches)
  useEffect(() => {
    const media = window.matchMedia(NARROW_QUERY)
    const update = (): void => setNarrow(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  return narrow
}

/** 窗口里展开的编辑表单在「取消」按钮上标 data-esc-cancel：按 Esc 等于点它，不关窗口。
 *  先退焦点所在的那个，再退最靠后的；收在折叠里的（inert）不算。 */
export function openFormCancel(popup: HTMLElement): HTMLButtonElement | undefined {
  const buttons = [...popup.querySelectorAll<HTMLButtonElement>('[data-esc-cancel]')].filter((button) => !button.closest('[inert]'))
  for (let node = document.activeElement; node && popup.contains(node); node = node.parentElement) {
    const inside = buttons.filter((button) => node?.contains(button))
    if (inside.length) return inside.at(-1)
  }
  return buttons.at(-1)
}

export interface SettingsDialogProps {
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  title: string
  closeLabel?: string
  nav: ReactNode
  narrowNav?: ReactNode
  narrow?: boolean
  children: ReactNode
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void
  'data-testid'?: string
}

export function SettingsDialog({
  isOpen,
  onOpenChange,
  title,
  closeLabel,
  nav,
  narrowNav,
  narrow,
  children,
  onKeyDown,
  'data-testid': testId
}: SettingsDialogProps): ReactElement {
  const t = useOptionalT()
  const stacked = narrow === true && narrowNav != null
  const layer = useRef(Symbol('settings-dialog')).current
  const nestedAbove = useModalsAbove(layer)
  const [peek, setPeek] = useState(false)
  const startPeek = (event: PointerEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement
    // 透视只为外观类滑块看实时效果；与界面外观无关的滑块用 data-no-peek 退出
    if (event.button !== 0 || !target.closest('.ui-slider__track, [data-slot="slider-control"]') || target.closest('[data-no-peek]')) return
    const row = target.closest<HTMLElement>('.ui-setting-row, [data-setting-row]')
    if (!row) return
    row.dataset.peek = ''
    setPeek(true)
    const end = (): void => {
      delete row.dataset.peek
      setPeek(false)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
    }
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
  }
  const popupRef = useRef<HTMLDivElement>(null)
  const openRef = useRef(isOpen)
  openRef.current = isOpen
  // 窗口里的控件自己失焦（比如搜索框按 Esc 清空后 blur）时，焦点会掉到页面上；把它拉回原处，和以前一样
  const keepFocusInside = (event: FocusEvent<HTMLDivElement>): void => {
    const popup = popupRef.current
    const lost = event.target
    if (event.relatedTarget != null || !popup || !popup.contains(lost)) return
    requestAnimationFrame(() => {
      if (!openRef.current || !popup.isConnected) return
      const active = document.activeElement
      if (active && active !== document.body) return
      ;(lost.isConnected ? lost : popup).focus({ preventScroll: true })
    })
  }
  const closeButton = (
    <IconButton
      aria-label={closeLabel ?? t('ui.close')}
      variant="ghost"
      className="ui-settings__close"
      onPress={() => onOpenChange(false)}
      data-testid="settings-close"
    >
      <X size={16} aria-hidden="true" />
    </IconButton>
  )
  // 底层是 coss（Base UI）对话框；设置里再开的 coss 对话框按嵌套处理，Esc 先关上面那层。
  // 打开时焦点落在窗口本身（和以前一样不跳到搜索框或第一个按钮）；里面已有聚焦的输入框就留着。
  return (
    <DialogPrimitive.Root
      open={isOpen}
      onOpenChange={(open, details) => {
        const cancel = details.reason === 'escape-key' && popupRef.current ? openFormCancel(popupRef.current) : undefined
        if (!cancel) return onOpenChange(open)
        details.cancel()
        cancel.click()
      }}
    >
      <DialogPrimitive.Portal data-react-aria-top-layer="">
        <DialogPrimitive.Viewport className="ui-modal-overlay ui-settings-overlay">
          <DialogPrimitive.Popup
            ref={popupRef}
            className="ui-settings-modal"
            data-nested-dialog-open={nestedAbove > 0 ? '1' : undefined}
            data-peek={peek ? '' : undefined}
            onBlur={keepFocusInside}
            initialFocus={() => {
              const popup = popupRef.current
              const active = document.activeElement
              return popup && active instanceof HTMLElement && popup.contains(active) ? active : popup
            }}
          >
            <div className="ui-settings-dialog">
              <div
                className="ui-settings"
                data-density-scope="comfortable"
                data-layout={stacked ? 'stacked' : 'split'}
                data-testid={testId}
                onKeyDown={onKeyDown}
                onPointerDownCapture={startPeek}
              >
                <ModalLayerToken token={layer} />
                {stacked ? (
                  <header className="ui-settings-narrow">
                    <div className="ui-settings-narrow__head">
                      <DialogPrimitive.Title className="ui-settings-narrow__title">
                        {title}
                      </DialogPrimitive.Title>
                      {closeButton}
                    </div>
                    {narrowNav}
                  </header>
                ) : (
                  nav
                )}
                <div className="ui-settings__pane">
                  {stacked ? null : (
                    <header className="ui-settings__head">
                      <DialogPrimitive.Title className="ui-settings__title">
                        {title}
                      </DialogPrimitive.Title>
                      {closeButton}
                    </header>
                  )}
                  <div className="ui-settings__content">{children}</div>
                </div>
              </div>
            </div>
          </DialogPrimitive.Popup>
        </DialogPrimitive.Viewport>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

const NAV_ITEM = '.ui-settings-nav__item'

function moveNavFocus(event: KeyboardEvent<HTMLElement>): void {
  const forward = event.key === 'ArrowDown'
  const backward = event.key === 'ArrowUp'
  const edge = event.key === 'Home' || event.key === 'End'
  if (!forward && !backward && !edge) return
  const target = event.target as HTMLElement
  if (!target.matches(NAV_ITEM)) return
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>(NAV_ITEM)]
  const at = items.indexOf(target)
  if (at < 0 || items.length === 0) return
  event.preventDefault()
  const next =
    event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (at + (forward ? 1 : -1) + items.length) % items.length
  items[next]?.focus()
}

export interface SettingsNavProps {
  label: string
  search?: ReactNode
  children: ReactNode
}

export function SettingsNav({ label, search, children }: SettingsNavProps): ReactElement {
  return (
    <nav className="ui-settings-nav" aria-label={label} onKeyDown={moveNavFocus}>
      {search != null ? <div className="ui-settings-nav__search">{search}</div> : null}
      <div className="ui-settings-nav__scroll">{children}</div>
    </nav>
  )
}

export function SettingsNavGroup({ title, children }: { title?: string; children: ReactNode }): ReactElement {
  return (
    <div className="ui-settings-nav__group" role="group" aria-label={title}>
      {title ? (
        <p className="ui-settings-nav__title" aria-hidden="true">
          {title}
        </p>
      ) : null}
      <ul className="ui-settings-nav__list">{children}</ul>
    </div>
  )
}

export interface SettingsNavItemProps {
  label: ReactNode
  icon?: ReactNode
  current?: boolean
  onPress: () => void
  className?: string
  'data-testid'?: string
}

export function SettingsNavItem({ label, icon, current, onPress, className, 'data-testid': testId }: SettingsNavItemProps): ReactElement {
  return (
    <li className="ui-settings-nav__entry">
      <button
        type="button"
        className={cx('ui-settings-nav__item', className)}
        data-active={current ? '1' : '0'}
        aria-current={current ? 'page' : undefined}
        data-testid={testId}
        onClick={onPress}
      >
        {icon != null ? <span className="ui-settings-nav__icon">{icon}</span> : null}
        <span className="ui-settings-nav__label">{label}</span>
      </button>
    </li>
  )
}

const TAB_ITEM = '[role="tab"]'

function moveTabFocus(event: KeyboardEvent<HTMLElement>): void {
  if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return
  const rtl = getComputedStyle(event.currentTarget).direction === 'rtl'
  const forwardKey = rtl ? 'ArrowLeft' : 'ArrowRight'
  const backwardKey = rtl ? 'ArrowRight' : 'ArrowLeft'
  const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>(TAB_ITEM)]
  const at = tabs.indexOf(document.activeElement as HTMLElement)
  if (at < 0) return
  const next =
    event.key === forwardKey
      ? (at + 1) % tabs.length
      : event.key === backwardKey
        ? (at - 1 + tabs.length) % tabs.length
        : event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? tabs.length - 1
            : -1
  if (next < 0) return
  event.preventDefault()
  for (const tab of tabs) tab.tabIndex = -1
  const target = tabs[next]
  if (!target) return
  target.tabIndex = 0
  target.focus()
  target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

function syncTabOverflow(bar: HTMLElement): void {
  const max = bar.scrollWidth - bar.clientWidth
  const start = Math.abs(bar.scrollLeft)
  bar.toggleAttribute('data-more-start', max > 1 && start > 1)
  bar.toggleAttribute('data-more-end', max > 1 && start < max - 1)
}

export function SettingsTabBar({ label, kind = 'pages', children }: {
  label: string
  /** groups：窄窗第一级，几个组等宽排开、图标在上 */
  kind?: 'pages' | 'groups'
  children: ReactNode
}): ReactElement {
  const bar = useRef<HTMLDivElement>(null)
  const shownTab = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const node = bar.current
    if (!node) return
    const selected = node.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
    if (selected && selected !== shownTab.current) {
      shownTab.current = selected
      selected.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    syncTabOverflow(node)
  })
  useEffect(() => {
    const node = bar.current
    if (!node) return
    const sync = (): void => syncTabOverflow(node)
    const wheel = (event: WheelEvent): void => {
      if (event.deltaY === 0 || Math.abs(event.deltaX) > Math.abs(event.deltaY) || node.scrollWidth <= node.clientWidth) return
      event.preventDefault()
      node.scrollLeft += event.deltaY
    }
    node.addEventListener('scroll', sync, { passive: true })
    node.addEventListener('wheel', wheel, { passive: false })
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sync)
    observer?.observe(node)
    return () => {
      node.removeEventListener('scroll', sync)
      node.removeEventListener('wheel', wheel)
      observer?.disconnect()
    }
  }, [])
  return (
    <div ref={bar} className="ui-settings-tabs" data-kind={kind} role="tablist" aria-label={label} onKeyDown={moveTabFocus}>
      {children}
    </div>
  )
}

export interface SettingsTabProps {
  label: ReactNode
  icon?: ReactNode
  selected?: boolean
  onPress: () => void
  'data-testid'?: string
}

export function SettingsTab({ label, icon, selected, onPress, 'data-testid': testId }: SettingsTabProps): ReactElement {
  return (
    <button
      type="button"
      role="tab"
      className="ui-settings-tab"
      aria-selected={selected ? 'true' : 'false'}
      tabIndex={selected ? 0 : -1}
      data-testid={testId}
      onClick={onPress}
    >
      {icon != null ? <span className="ui-settings-tab__icon">{icon}</span> : null}
      <span className="ui-settings-tab__label">{label}</span>
    </button>
  )
}

export type SettingsSearchResultKind = 'hit' | 'child' | 'more'

export interface SettingsSearchResult {
  key: string
  kind: SettingsSearchResultKind
  icon?: ReactNode
  primary: string
  secondary?: string
  label: string
  preferred?: boolean
  'data-testid'?: string
}

function matchRange(text: string, query: string): [number, number] | null {
  const needle = query.trim().toLowerCase()
  if (!needle) return null
  const start = text.toLowerCase().indexOf(needle)
  if (start < 0 || text.toLowerCase().length !== text.length) return null
  return [start, start + needle.length]
}

export function SettingsSearchMatch({ text, query }: { text: string; query: string }): ReactElement {
  const range = matchRange(text, query)
  if (!range) return <>{text}</>
  return (
    <>
      {text.slice(0, range[0])}
      <mark className="ui-settings-search__match">{text.slice(range[0], range[1])}</mark>
      {text.slice(range[1])}
    </>
  )
}

export interface SettingsSearchProps {
  value: string
  onChange: (value: string) => void
  results: readonly SettingsSearchResult[]
  onSelect: (result: SettingsSearchResult) => void
  label: string
  placeholder?: string
  resultsLabel: string
  emptyLabel: string
  /** 没有结果时的下一步提示，和可直接选的常用项 */
  emptyHint?: string
  suggestions?: readonly SettingsSearchResult[]
  isDisabled?: boolean
  'data-testid'?: string
}

export const SettingsSearch = forwardRef<HTMLInputElement, SettingsSearchProps>(function SettingsSearch(
  { value, onChange, results: found, onSelect, label, placeholder, resultsLabel, emptyLabel, emptyHint, suggestions, isDisabled, 'data-testid': testId },
  ref
) {
  const empty = found.length === 0
  const results = empty ? suggestions ?? [] : found
  const listId = useId()
  const [active, setActive] = useState(0)
  const [focused, setFocused] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  const open = focused && value.trim() !== ''
  const safeActive = results.length === 0 ? -1 : Math.min(active, results.length - 1)

  const preferred = Math.max(0, results.findIndex((result) => result.preferred))

  useEffect(() => {
    setActive(preferred)
  }, [value, preferred])

  useEffect(() => {
    if (!open || safeActive < 0) return
    list.current?.querySelector<HTMLElement>(`[data-index="${safeActive}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [open, safeActive])

  const choose = (result: SettingsSearchResult | undefined, input: HTMLInputElement): void => {
    if (!result) return
    onSelect(result)
    input.blur()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) {
      if (event.key === 'Escape') event.stopPropagation()
      return
    }
    if (!open) return
    const input = event.currentTarget
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onChange('')
      input.blur()
    } else if (event.key === 'Tab') {
      onChange('')
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const size = Math.max(1, results.length)
      setActive((index) => (index + (event.key === 'ArrowDown' ? 1 : -1) + size) % size)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      choose(results[safeActive], input)
    }
  }

  const renderRow = (result: SettingsSearchResult, index: number): ReactElement => (
    <div
      key={result.key}
      id={`${listId}-${index}`}
      role="option"
      aria-selected={index === safeActive}
      aria-label={result.label}
      className="ui-settings-search__result"
      data-kind={result.kind}
      data-index={index}
      data-highlighted={index === safeActive ? '' : undefined}
      data-testid={result['data-testid']}
      onMouseDown={(event) => event.preventDefault()}
      onMouseMove={() => setActive(index)}
      onClick={() => {
        const input = list.current?.parentElement?.querySelector('input')
        onSelect(result)
        input?.blur()
      }}
    >
      {result.kind === 'hit' ? (
        <span className="ui-settings-search__hit">
          <span className="ui-settings-search__heading">
            {result.icon != null ? <span className="ui-settings-search__glyph">{result.icon}</span> : null}
            <span className="ui-settings-search__primary">
              <SettingsSearchMatch text={result.primary} query={value} />
            </span>
          </span>
          {result.secondary ? (
            <span className="ui-settings-search__via">
              <SettingsSearchMatch text={result.secondary} query={value} />
            </span>
          ) : null}
        </span>
      ) : (
        <span className="ui-settings-search__child">
          {result.kind === 'child' ? <SettingsSearchMatch text={result.primary} query={value} /> : result.primary}
        </span>
      )}
    </div>
  )

  return (
    <div
      className="ui-settings-search"
      data-disabled={isDisabled ? '1' : undefined}
      data-testid={testId}
      onMouseDown={(event) => {
        const target = event.target as HTMLElement
        if (target.closest('.ui-settings-search__results') || target.tagName === 'INPUT') return
        event.preventDefault()
        event.currentTarget.querySelector('input')?.focus()
      }}
    >
      <Search className="ui-settings-search__icon" size={14} aria-hidden="true" />
      <input
        ref={ref}
        className="ui-settings-search__input"
        type="text"
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-autocomplete="list"
        aria-activedescendant={open && safeActive >= 0 ? `${listId}-${safeActive}` : undefined}
        placeholder={placeholder}
        value={value}
        disabled={isDisabled}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => onChange(event.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false)
          onChange('')
        }}
        onKeyDown={onKeyDown}
      />
      {!focused && value === '' && !isDisabled ? <Kbd className="ui-settings-search__hint">/</Kbd> : null}
      {open ? (
        <div
          ref={list}
          id={listId}
          className="ui-settings-search__results ui-float"
          role={empty ? undefined : 'listbox'}
          data-empty={empty ? '' : undefined}
          aria-label={resultsLabel}
        >
          {empty ? (
            <div className="ui-settings-search__empty" role="status">
              <SearchX size={28} aria-hidden="true" />
              <span>{emptyLabel}</span>
              {emptyHint ? <small className="ui-settings-search__empty-hint">{emptyHint}</small> : null}
            </div>
          ) : null}
          {empty ? (results.length > 0 ? <div role="listbox" aria-label={resultsLabel}>{results.map(renderRow)}</div> : null) : results.map(renderRow)}
        </div>
      ) : null}
    </div>
  )
})
