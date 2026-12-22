import { useCallback, useEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../../i18n'
import { loadSerif } from '../../lib/appearance-v3'
import { popModal, pushModal } from '../../lib/modalLayer'
import { useStore } from '../../state/store'
import { CloseButton } from '../../ui'
import { fill } from '../usage/profile-text'
import { DaysPage } from './pages/DaysPage'
import { HoursPage } from './pages/HoursPage'
import { LetterPage } from './pages/LetterPage'
import { NewsPage } from './pages/NewsPage'
import { OpenPage } from './pages/OpenPage'
import { readFamily } from './pages/page'
import { PosterPage } from './pages/PosterPage'
import { ProjectsPage } from './pages/ProjectsPage'
import { TotalsPage } from './pages/TotalsPage'
import { WishesPage } from './pages/WishesPage'
import { WordsPage } from './pages/WordsPage'
import { loadRecapData, type RecapData } from './recap-data'
import { recapYear } from './recap-format'
import { openLetter } from './recap-letter'
import { recapText } from './recap-text'
import { createWheelTurner, scrollsInside } from './recap-wheel'
import { InkScene } from './scenes/InkScene'
import './recap.css'
import './recap-pages.css'

const PAGES = ['open', 'totals', 'days', 'hours', 'words', 'projects', 'letter', 'news', 'wishes', 'poster'] as const
const LEAVE_MS = 1000
const BACK_ZONE = 0.28
const HELD = 'button, a, input, textarea, label, [data-recap-hold]'

type Load = { state: 'loading' } | { state: 'ready'; data: RecapData } | { state: 'empty' } | { state: 'failed'; error: string }

export function YearRecap({ loaded, onClose }: { loaded?: RecapData; onClose: () => void }) {
  const { lang } = useI18n()
  const text = recapText(lang)
  const [year] = useState(() => loaded?.recap.year ?? recapYear(new Date()))
  const root = useRef<HTMLDivElement>(null)
  const pickerOpen = useRef(false)
  const [load, setLoad] = useState<Load>(loaded ? { state: 'ready', data: loaded } : { state: 'loading' })
  const [fontsReady, setFontsReady] = useState(false)
  const [turned, setTurned] = useState<{ page: number; leaving: number | null; back: boolean; x: number; y: number }>({ page: 0, leaving: null, back: false, x: 0, y: 0 })
  const { page, leaving } = turned
  const data = load.state === 'ready' ? load.data : null
  const ready = data !== null && fontsReady

  useEffect(() => {
    openLetter(year)
    if (loaded) return
    let live = true
    loadRecapData(year).then(
      (value) => { if (live) setLoad(value ? { state: 'ready', data: value } : { state: 'empty' }) },
      (error: unknown) => { if (live) setLoad({ state: 'failed', error: error instanceof Error ? error.message : String(error) }) }
    )
    return () => { live = false }
  }, [year, loaded])

  useEffect(() => {
    let live = true
    void loadSerif()
      .then(() => document.fonts.load(`700 100px ${readFamily()}`, `${year}`))
      .catch(() => undefined)
      .then(() => { if (live) setFontsReady(true) })
    return () => { live = false }
  }, [year])

  const go = useCallback((next: number, from?: { x: number; y: number }) => {
    if (!ready || next < 0 || next >= PAGES.length) return
    setTurned((prev) => (prev.page === next ? prev : { page: next, leaving: prev.page, back: next < prev.page, x: from?.x ?? window.innerWidth / 2, y: from?.y ?? window.innerHeight / 2 }))
  }, [ready])

  useEffect(() => {
    if (leaving === null) return
    const timer = window.setTimeout(() => setTurned((prev) => ({ ...prev, leaving: null })), LEAVE_MS)
    return () => window.clearTimeout(timer)
  }, [page, leaving])

  useEffect(() => {
    const token = Symbol('year-recap')
    const before = document.activeElement
    pushModal(token)
    root.current?.focus()
    return () => {
      popModal(token)
      if (before instanceof HTMLElement) before.focus()
    }
  }, [])

  // 翻页会卸掉刚按过的控件，焦点落回节目本身
  useEffect(() => {
    if (!root.current?.contains(document.activeElement)) root.current?.focus()
  }, [page, leaving])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const box = root.current
      if (!box || pickerOpen.current || event.isComposing) return
      const target = event.target instanceof Element ? event.target : null
      const typing = target?.closest('input:not([type="checkbox"]), textarea')
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (typing) box.focus()
        else onClose()
        return
      }
      if (event.key === 'Tab') {
        const stops = [...box.querySelectorAll<HTMLElement>('button:not([disabled]), textarea, [role="switch"]')].filter((el) => el.offsetParent && el.tabIndex >= 0)
        const edge = event.shiftKey ? stops[0] : stops.at(-1)
        const outside = !target || !box.contains(target) || (event.shiftKey && target === box)
        if (edge && (outside || target === edge)) {
          event.preventDefault()
          ;(event.shiftKey ? stops.at(-1) : stops[0])?.focus()
        }
        return
      }
      if (typing || event.ctrlKey || event.metaKey || event.altKey) return
      const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown' || event.key === 'PageDown' || (event.key === ' ' && target === box)
      const back = event.key === 'ArrowLeft' || event.key === 'ArrowUp' || event.key === 'PageUp'
      if (!forward && !back) return
      event.preventDefault()
      event.stopImmediatePropagation()
      go(page + (forward ? 1 : -1))
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [go, onClose, page])

  const [turner] = useState(createWheelTurner)
  useEffect(() => {
    const box = root.current
    if (!box) return
    const onWheel = (event: WheelEvent): void => {
      const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX
      if (event.ctrlKey || pickerOpen.current || !delta || scrollsInside(event.target, box, delta)) return
      event.preventDefault()
      const step = turner(delta, event.timeStamp)
      if (step) go(page + step, { x: event.clientX, y: event.clientY })
    }
    box.addEventListener('wheel', onWheel, { passive: false })
    return () => box.removeEventListener('wheel', onWheel)
  }, [go, page, turner])

  const turn = (event: MouseEvent<HTMLDivElement>): void => {
    // 模型菜单挂在 body 上，它的点击也会沿 React 树冒到这里
    if (!(event.target instanceof Element) || !root.current?.contains(event.target) || event.target.closest(HELD)) return
    if (!window.getSelection()?.isCollapsed) return
    go(page + (event.clientX < window.innerWidth * BACK_ZONE ? -1 : 1), { x: event.clientX, y: event.clientY })
  }

  const onPicker = useCallback((open: boolean) => { pickerOpen.current = open }, [])
  const setup = (): void => {
    onClose()
    useStore.getState().openSettings('models')
  }

  const pageOf = (index: number, all: RecapData): ReactNode => {
    const props = { data: all, lang, text, frozen: index !== page }
    switch (PAGES[index]) {
      case 'open': return <OpenPage {...props} />
      case 'totals': return <TotalsPage {...props} />
      case 'days': return <DaysPage {...props} />
      case 'hours': return <HoursPage {...props} />
      case 'words': return <WordsPage {...props} />
      case 'projects': return <ProjectsPage {...props} />
      case 'letter': return <LetterPage {...props} onPicker={onPicker} onSetup={setup} />
      case 'news': return <NewsPage {...props} />
      case 'wishes': return <WishesPage {...props} />
      case 'poster': return <PosterPage {...props} />
    }
  }
  const waiting = (): ReactNode => {
    if (load.state === 'empty') return <p>{text.empty}</p>
    if (load.state === 'failed') return <><p>{text.failed}</p><small>{load.error}</small></>
    return <p role="status">{text.loading}</p>
  }

  const scene = ready ? PAGES[page] : load.state === 'ready' ? 'loading' : load.state
  return createPortal(
    <div ref={root} className="recap" role="dialog" aria-modal="true" aria-label={fill(text.title, { year })} tabIndex={-1} onClick={turn} data-page={scene} data-testid="year-recap">
      {ready && data ? (leaving === null ? [page] : [leaving, page]).map((index) => (
        <div
          key={PAGES[index]}
          className="recap-page"
          data-style={PAGES[index]}
          data-enter={index === page && leaving !== null ? (turned.back ? 'back' : 'next') : undefined}
          inert={index !== page}
          style={{ '--x': `${turned.x}px`, '--y': `${turned.y}px` } as CSSProperties}
        >
          {pageOf(index, data)}
        </div>
      )) : (
        <div className="recap-page" data-style="loading">
          <InkScene spinning={scene === 'loading'} />
          <div className="recap-waiting">{waiting()}</div>
        </div>
      )}
      <div className="recap-drag" aria-hidden="true" />
      <CloseButton className="recap-close" onPress={onClose} aria-label={text.close} />
      {ready ? (
        <nav className="recap-strokes" data-recap-hold="">
          {PAGES.map((item, i) => (
            <button key={item} type="button" aria-label={fill(text.page, { n: i + 1, total: PAGES.length })} aria-current={i === page ? 'step' : undefined} data-past={i < page || undefined} onClick={(event) => go(i, event.detail ? { x: event.clientX, y: event.clientY } : undefined)} />
          ))}
        </nav>
      ) : null}
    </div>,
    document.body
  )
}
