import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import type { YearRecap } from '../../../../shared/year-recap'
import { fill } from '../usage/profile-text'
import { clock, dayName, monthName, peakHour, recapMonths, roughNumber } from './recap-format'
import type { RecapText } from './recap-text'

export interface PosterParts {
  totals: boolean
  days: boolean
  hours: boolean
  words: boolean
  letter: boolean
}

const BARS_WIDTH = 1000
const BARS_HEIGHT = 150

function DayBars({ recap, lang }: { recap: YearRecap; lang: string }) {
  const most = Math.max(1, ...recap.days.map((day) => day.count))
  const step = BARS_WIDTH / recap.days.length
  return (
    <svg className="recap-poster-days" viewBox={`0 0 ${BARS_WIDTH} ${BARS_HEIGHT + 24}`} aria-hidden="true">
      {recap.days.map((day, i) => {
        const tall = day.count ? 3 + (day.count / most) * (BARS_HEIGHT - 3) : 1
        return <rect key={day.date} data-seal={day.date === recap.busiest?.date || undefined} x={i * step} y={BARS_HEIGHT - tall} width={step * 0.66} height={tall} />
      })}
      {recapMonths(recap.days).map((month) => <text key={month.month} x={month.start * step} y={BARS_HEIGHT + 20}>{monthName(month.month, lang)}</text>)}
    </svg>
  )
}

function HourBars({ hours }: { hours: readonly number[] }) {
  const most = Math.max(1, ...hours)
  const peak = peakHour(hours)
  return (
    <svg className="recap-poster-clock" viewBox="0 0 240 92" aria-hidden="true">
      {hours.map((count, hour) => <rect key={hour} data-seal={hour === peak || undefined} x={hour * 10} y={70 - (count / most) * 68} width="7" height={2 + (count / most) * 68} />)}
      {[0, 6, 12, 18].map((hour) => <text key={hour} x={hour * 10} y={88}>{hour}</text>)}
    </svg>
  )
}

interface Fit {
  scale: number
  width: number
  height: number
}

function useFit(frame: RefObject<HTMLDivElement | null>, art: RefObject<HTMLDivElement | null>): Fit {
  const [fit, setFit] = useState<Fit>({ scale: 1, width: 0, height: 0 })
  useLayoutEffect(() => {
    const box = frame.current
    const poster = art.current
    if (!box || !poster) return
    const measure = (): void => {
      const { offsetWidth: width, offsetHeight: height } = poster
      const scale = Math.min(1, box.clientWidth / width, box.clientHeight / height)
      setFit((prev) => (prev.scale === scale && prev.width === width && prev.height === height ? prev : { scale, width, height }))
    }
    const observer = new ResizeObserver(measure)
    observer.observe(box)
    observer.observe(poster)
    measure()
    return () => observer.disconnect()
  }, [frame, art])
  return fit
}

interface PosterProps {
  recap: YearRecap
  letter: string | null
  parts: PosterParts
  text: RecapText
  lang: string
  art: RefObject<HTMLDivElement | null>
}

export function RecapPoster({ recap, letter, parts, text, lang, art }: PosterProps) {
  const frame = useRef<HTMLDivElement>(null)
  const fit = useFit(frame, art)
  const most = recap.words[0]?.count ?? 1
  const facts: Array<readonly [string, string]> = [
    [recap.sessions.toLocaleString(lang), text.slotSessions],
    [roughNumber(recap.chars, lang), text.slotChars],
    [String(recap.activeDays), text.slotDays],
    [String(recap.longestStreak), text.slotStreak]
  ]
  return (
    <div ref={frame} className="recap-poster-frame">
      <div className="recap-poster-slot" style={{ width: fit.width * fit.scale, height: fit.height * fit.scale }}>
        <div ref={art} className="recap-poster" data-testid="recap-poster" style={{ transform: `scale(${fit.scale})` }}>
          <header>
            <p className="recap-poster-year">{recap.year}</p>
            {parts.totals ? (
              <div className="recap-poster-said">
                <b>{recap.messages.toLocaleString(lang)}</b>
                <p>{text.posterSaid}</p>
              </div>
            ) : null}
          </header>
          {parts.totals ? <dl className="recap-poster-facts">{facts.map(([value, label]) => <div key={label}><dd>{value}</dd><dt>{label}</dt></div>)}</dl> : null}
          {parts.days ? (
            <section>
              <DayBars recap={recap} lang={lang} />
              {recap.busiest ? <p>{fill(text.busiest, { date: dayName(recap.busiest.date, lang), n: recap.busiest.count })}</p> : null}
            </section>
          ) : null}
          {(parts.letter && letter) || parts.hours ? (
            <section className="recap-poster-body">
              {parts.letter && letter ? <div className="recap-poster-letter">{letter.split(/\n+/).map((line, i) => <p key={i}>{line}</p>)}</div> : null}
              {parts.hours ? (
                <div className="recap-poster-hours">
                  <HourBars hours={recap.hours} />
                  <p>{fill(text.peak, { hour: peakHour(recap.hours) })}</p>
                  {recap.latest ? <p>{fill(text.latest, { date: dayName(recap.latest.date, lang), time: clock(recap.latest.minutes, lang) })}</p> : null}
                </div>
              ) : null}
            </section>
          ) : null}
          <footer>
            <p>{parts.words ? recap.words.map((word) => <span key={word.text} style={{ '--weight': word.count / most } as CSSProperties}>{word.text}</span>) : null}</p>
            <b>砚</b>
          </footer>
        </div>
      </div>
    </div>
  )
}
