import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { YearRecap as Recap } from '../../../../shared/year-recap'
import { useI18n } from '../../i18n'
import { loadSerif } from '../../lib/appearance-v3'
import { popModal, pushModal } from '../../lib/modalLayer'
import { useStore } from '../../state/store'
import { Button, CloseButton, Switch, useReducedMotion } from '../../ui'
import { Copy, Download } from '../../ui/icons'
import { fill } from '../usage/profile-text'
import { dripShape, mistShape, moonShape, textShape, whirlShape, type Box, type MoonLayout } from './ink-shapes'
import { createInkStage, inkCount, type InkPoint, type InkStage } from './ink-stage'
import { exportPoster } from './recap-export'
import { clock, dayName, monthName, peakHour, recapMonths, recapYear, roughNumber } from './recap-format'
import { readLetter, RecapLetter, type SavedLetter } from './RecapLetter'
import { RecapPoster, type PosterParts } from './RecapPoster'
import { recapText } from './recap-text'
import './recap.css'

const PAGES = ['open', 'totals', 'days', 'hours', 'words', 'letter', 'poster'] as const
const WORD_TURN_MS = 3200
const WORD_HOLD_MS = 140
const RESIZE_MS = 120
const BACK_ZONE = 0.28
const DIAL_LABEL_GAP = 20
const HELD = 'button, a, input, textarea, label, [data-recap-hold]'

interface Layout {
  hero: Box
  drip: Box
  moon: MoonLayout
  whirl: Box
  whole: Box
  low: Box
}

function layoutOf(width: number, height: number): Layout {
  return {
    hero: { x: width * 0.12, y: height * 0.15, width: width * 0.76, height: height * 0.4 },
    drip: { x: width * 0.07, y: 112, width: width * 0.86, height: height * 0.5 },
    moon: width < 760
      ? { x: width / 2, y: height * 0.36, radius: Math.min(width * 0.36, height * 0.24) }
      : { x: width * 0.67, y: height * 0.47, radius: Math.min(width * 0.25, height * 0.34) },
    whirl: { x: width * 0.2, y: height * 0.12, width: width * 0.6, height: height * 0.5 },
    whole: { x: 0, y: 0, width, height },
    low: { x: 0, y: height * 0.52, width, height: height * 0.6 }
  }
}

const readFamily = (): string => getComputedStyle(document.documentElement).getPropertyValue('--font-read')

type Load = { state: 'loading' } | { state: 'ready'; recap: Recap } | { state: 'empty' } | { state: 'failed'; error: string }

export function YearRecap({ onClose }: { onClose: () => void }) {
  const { lang } = useI18n()
  const text = recapText(lang)
  const [year] = useState(() => recapYear(new Date()))
  const reduced = useReducedMotion()
  const root = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const poster = useRef<HTMLDivElement>(null)
  const ink = useRef<InkStage | null>(null)
  const touch = useRef<InkPoint | null>(null)
  const pickerOpen = useRef(false)
  const holdTimer = useRef(0)
  const [plain, setPlain] = useState(false)
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [fontsReady, setFontsReady] = useState(false)
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  const [page, setPage] = useState(0)
  const [word, setWord] = useState(0)
  const [heldWord, setHeldWord] = useState(false)
  const [letter, setLetter] = useState<SavedLetter | null>(() => readLetter(year))
  const [writing, setWriting] = useState(false)
  const [parts, setParts] = useState<PosterParts>({ totals: true, days: true, hours: true, words: true, letter: true })
  const [busy, setBusy] = useState(false)
  const recap = load.state === 'ready' ? load.recap : null
  const ready = recap !== null && fontsReady
  const name = PAGES[page]
  const layout = useMemo(() => (size ? layoutOf(size.width, size.height) : null), [size])

  useEffect(() => {
    let live = true
    window.yan.yearRecap(year).then(
      (value) => { if (live) setLoad(value ? { state: 'ready', recap: value } : { state: 'empty' }) },
      (error: unknown) => { if (live) setLoad({ state: 'failed', error: error instanceof Error ? error.message : String(error) }) }
    )
    return () => { live = false }
  }, [year])

  useEffect(() => {
    if (!recap) return
    let live = true
    const letters = `${recap.year}${recap.messages.toLocaleString(lang)}${recap.words.map((w) => w.text).join('')}`
    void loadSerif()
      .then(() => document.fonts.load(`700 100px ${readFamily()}`, letters))
      .catch(() => undefined)
      .then(() => { if (live) setFontsReady(true) })
    return () => { live = false }
  }, [recap, lang])

  useLayoutEffect(() => {
    const element = canvas.current
    if (!element) return
    const measure = (): void => setSize({ width: element.clientWidth, height: element.clientHeight })
    measure()
    const stage = createInkStage(element, inkCount(element.clientWidth, element.clientHeight), () => setPlain(true))
    ink.current = stage
    if (!stage) setPlain(true)
    let timer = 0
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer)
      timer = window.setTimeout(measure, RESIZE_MS)
    })
    observer.observe(element)
    return () => {
      window.clearTimeout(timer)
      observer.disconnect()
      stage?.dispose()
      ink.current = null
    }
  }, [])

  // 只有对应的页才关心写到哪个词、是不是在落笔，其他页不必为它们重新换形
  const bigText = !recap ? '' : name === 'open' ? String(recap.year) : name === 'totals' ? recap.messages.toLocaleString(lang) : name === 'words' ? recap.words[word]?.text ?? String(recap.year) : ''
  // 寄语页的山压低，正文后面留白
  const lowMist = name === 'letter'
  const spinning = load.state === 'loading' || (recap !== null && !fontsReady) || (name === 'letter' && writing)
  useEffect(() => {
    const stage = ink.current
    if (!stage || !layout) return
    const from = touch.current ?? undefined
    touch.current = null
    const shape = (): Float32Array => {
      if (spinning) return whirlShape(stage.count, layout.whirl)
      if (recap && bigText) return textShape(stage.count, bigText, (px) => `700 ${px}px ${readFamily()}`, layout.hero)
      if (recap && name === 'days') return dripShape(stage.count, recap.days.map((day) => ({ value: day.count, seal: day.date === recap.busiest?.date })), layout.drip)
      if (recap && name === 'hours') return moonShape(stage.count, recap.hours, layout.moon)
      return mistShape(stage.count, lowMist ? layout.low : layout.whole)
    }
    const { x, y, width, height } = layout.whirl
    stage.morph(shape(), { spin: spinning ? { x: x + width / 2, y: y + height / 2 } : undefined, from })
  }, [layout, recap, name, bigText, spinning, lowMist])

  const wordCount = recap?.words.length ?? 0
  useEffect(() => {
    if (name !== 'words' || heldWord || reduced || wordCount < 2) return
    const timer = window.setInterval(() => setWord((i) => (i + 1) % wordCount), WORD_TURN_MS)
    return () => window.clearInterval(timer)
  }, [name, heldWord, reduced, wordCount])

  const holdWord = (index: number, wait: number): void => {
    window.clearTimeout(holdTimer.current)
    holdTimer.current = window.setTimeout(() => {
      setHeldWord(true)
      setWord(index)
    }, wait)
  }
  useEffect(() => () => window.clearTimeout(holdTimer.current), [])

  const go = useCallback((next: number, from?: InkPoint) => {
    if (!ready || next < 0 || next >= PAGES.length) return
    touch.current = from ?? { x: window.innerWidth / 2, y: window.innerHeight / 2 }
    window.clearTimeout(holdTimer.current)
    setHeldWord(false)
    setPage(next)
  }, [ready])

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
  }, [page])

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
  const send = async (kind: 'copy' | 'save'): Promise<void> => {
    if (!poster.current) return
    setBusy(true)
    await exportPoster(poster.current, kind, year, text)
    setBusy(false)
  }

  const line = (content: ReactNode): ReactNode => <p className="recap-line">{content}</p>
  const note = (content: ReactNode, order = 1): ReactNode => <p className="recap-note" style={{ '--order': order } as CSSProperties}>{content}</p>
  const inked = bigText ? <p className={plain ? 'recap-plain' : 'sr-only'}>{bigText}</p> : null

  const content = (): ReactNode => {
    if (load.state === 'empty') return <div className="recap-caption">{line(text.empty)}</div>
    if (load.state === 'failed') return <div className="recap-caption">{line(text.failed)}{note(load.error)}</div>
    if (!recap || !ready || !layout) return <div className="recap-caption" data-low="" role="status">{line(text.loading)}</div>
    switch (name) {
      case 'open':
        return <div className="recap-caption">{inked}{line(fill(text.first, { date: dayName(recap.from, lang) }))}</div>
      case 'totals':
        return (
          <div className="recap-caption">
            {inked}
            {line(fill(text.messages, { days: recap.activeDays }))}
            {note(fill(text.totals, { sessions: recap.sessions.toLocaleString(lang), chars: roughNumber(recap.chars, lang), streak: recap.longestStreak }))}
          </div>
        )
      case 'days': {
        const step = layout.drip.width / recap.days.length
        return (
          <>
            {recapMonths(recap.days).map((month, i) => (
              <p key={month.month} className="recap-month" style={{ left: layout.drip.x + month.start * step, top: layout.drip.y, '--order': i * 0.5 } as CSSProperties}>
                {monthName(month.month, lang)}<b>{month.count.toLocaleString(lang)}</b>
              </p>
            ))}
            {recap.busiest ? <div className="recap-caption" data-low="">{line(fill(text.busiest, { date: dayName(recap.busiest.date, lang), n: recap.busiest.count }))}</div> : null}
          </>
        )
      }
      case 'hours': {
        const { x, y, radius } = layout.moon
        return (
          <>
            {[0, 6, 12, 18].map((hour) => {
              const angle = (hour / 24) * Math.PI * 2
              return <span key={hour} className="recap-hour" style={{ left: x + Math.sin(angle) * (radius + DIAL_LABEL_GAP), top: y - Math.cos(angle) * (radius + DIAL_LABEL_GAP) }}>{hour}</span>
            })}
            <div className="recap-caption" data-side="">
              {line(fill(text.peak, { hour: peakHour(recap.hours) }))}
              {recap.latest ? note(fill(text.latest, { date: dayName(recap.latest.date, lang), time: clock(recap.latest.minutes, lang) })) : null}
            </div>
          </>
        )
      }
      case 'words':
        return (
          <div className="recap-caption" data-words="">
            {inked}
            <div className="recap-words" data-recap-hold="">
              {recap.words.map((item, i) => (
                <button
                  key={item.text}
                  type="button"
                  aria-pressed={i === word}
                  aria-label={`${item.text} ${fill(text.times, { n: item.count })}`}
                  style={{ '--weight': item.count / recap.words[0].count, '--order': i * 0.35 } as CSSProperties}
                  onPointerEnter={() => holdWord(i, WORD_HOLD_MS)}
                  onPointerLeave={() => window.clearTimeout(holdTimer.current)}
                  onClick={() => holdWord(i, 0)}
                >
                  {item.text}<small>{item.count}</small>
                </button>
              ))}
            </div>
            {recap.phrases.length ? note(`${text.phrases} ${recap.phrases.map((item) => fill(text.quote, { text: item.text, n: item.count })).join(' · ')}`, 4) : null}
          </div>
        )
      case 'letter':
        return <RecapLetter recap={recap} lang={lang} text={text} letter={letter} writing={writing} onWriting={setWriting} onLetter={setLetter} onPicker={onPicker} onSetup={setup} />
      case 'poster': {
        const toggles: Array<[keyof PosterParts, string]> = [['totals', text.partTotals], ['days', text.partDays], ['hours', text.partHours], ['words', text.partWords], ['letter', text.partLetter]]
        return (
          <div className="recap-finale" data-recap-hold="">
            <RecapPoster recap={recap} letter={letter?.text ?? null} parts={parts} text={text} lang={lang} art={poster} />
            <div className="recap-finale-bar">
              <div role="group" aria-label={text.show}>
                {toggles.filter(([key]) => key !== 'letter' || letter).map(([key, label]) => (
                  <Switch key={key} isSelected={parts[key]} onChange={(on) => setParts((prev) => ({ ...prev, [key]: on }))} data-testid={`recap-part-${key}`}>{label}</Switch>
                ))}
              </div>
              <Button variant="secondary" icon={<Copy />} isDisabled={busy} onPress={() => void send('copy')} data-testid="recap-copy">{text.copy}</Button>
              <Button variant="primary" icon={<Download />} isDisabled={busy} onPress={() => void send('save')} data-testid="recap-save">{text.save}</Button>
            </div>
          </div>
        )
      }
    }
  }

  const scene = ready ? name : load.state
  return createPortal(
    <div ref={root} className="recap" role="dialog" aria-modal="true" aria-label={fill(text.title, { year })} tabIndex={-1} onClick={turn} data-page={scene} data-testid="year-recap">
      <canvas ref={canvas} className="recap-ink" aria-hidden="true" />
      <div className="recap-drag" aria-hidden="true" />
      <div key={scene} className="recap-page">{content()}</div>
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
