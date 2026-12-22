import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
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

const DRIP_WIDTH = 1040
const DRIP_HEIGHT = 168
const DIAL_INNER = 48
const DIAL_ROW = 7.4

export function Drips({ recap, lang }: { recap: YearRecap; lang: string }) {
  const max = Math.max(1, ...recap.days.map((day) => day.count))
  const step = DRIP_WIDTH / recap.days.length
  const wide = Math.min(5, step * 0.56)
  return (
    <svg className="recap-poster-drips" viewBox={`0 -26 ${DRIP_WIDTH} ${DRIP_HEIGHT + 34}`} aria-hidden="true">
      {recapMonths(recap.days).map((month) => <text key={month.month} x={month.start * step} y={-12}>{monthName(month.month, lang)}</text>)}
      <line x1="0" y1="0" x2={DRIP_WIDTH} y2="0" />
      {recap.days.map((day, i) => {
        if (!day.count) return null
        const x = (i + 0.5) * step
        const y = (0.04 + 0.96 * (day.count / max) ** 0.8) * DRIP_HEIGHT
        return (
          <g key={day.date} data-seal={day.date === recap.busiest?.date || undefined}>
            <path d={`M${x - wide / 2} 0 L${x - wide / 5} ${y} L${x + wide / 5} ${y} L${x + wide / 2} 0Z`} />
            <ellipse cx={x} cy={y} rx={wide * 0.62} ry={wide * 0.86} />
          </g>
        )
      })}
    </svg>
  )
}

function Dial({ hours }: { hours: readonly number[] }) {
  const max = Math.max(1, ...hours)
  const peak = peakHour(hours)
  return (
    <svg className="recap-poster-dial" viewBox="-122 -122 244 244" aria-hidden="true">
      <defs><mask id="recap-poster-moon"><circle r="34" fill="white" /><circle cx="16" cy="-6" r="29" fill="black" /></mask></defs>
      <circle r="34" mask="url(#recap-poster-moon)" />
      {hours.flatMap((value, hour) => {
        const turn = (hour / 24) * Math.PI * 2
        return Array.from({ length: Math.max(1, Math.round((value / max) * 8)) }, (_, i) => {
          const reach = DIAL_INNER + i * DIAL_ROW
          return <circle key={`${hour}-${i}`} data-seal={hour === peak || undefined} cx={Math.sin(turn) * reach} cy={-Math.cos(turn) * reach} r={2.5 + i * 0.14} />
        })
      })}
      {[0, 6, 12, 18].map((hour) => <text key={hour} x={Math.sin((hour / 24) * Math.PI * 2) * 114} y={-Math.cos((hour / 24) * Math.PI * 2) * 114}>{hour}</text>)}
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
  return (
    <div ref={frame} className="recap-poster-frame">
      <div className="recap-poster-slot" style={{ width: fit.width * fit.scale, height: fit.height * fit.scale }}>
        <div ref={art} className="recap-poster" data-testid="recap-poster" style={{ transform: `scale(${fit.scale})` }}>
          {parts.days ? <Drips recap={recap} lang={lang} /> : null}
          <div className="recap-poster-body">
            <div className="recap-poster-main">
              <p className="recap-poster-year">{recap.year}</p>
              {parts.totals ? (
                <>
                  <p className="recap-poster-lead"><b>{recap.messages.toLocaleString(lang)}</b> {fill(text.messages, { days: recap.activeDays })}</p>
                  <p>{fill(text.totals, { sessions: recap.sessions.toLocaleString(lang), chars: roughNumber(recap.chars, lang), streak: recap.longestStreak })}</p>
                </>
              ) : null}
              {parts.days && recap.busiest ? <p>{fill(text.busiest, { date: dayName(recap.busiest.date, lang), n: recap.busiest.count })}</p> : null}
            </div>
            {parts.letter && letter ? <div className="recap-poster-letter">{letter.split(/\n+/).map((line, i) => <p key={i}>{line}</p>)}</div> : null}
            {parts.hours ? (
              <div className="recap-poster-hours">
                <Dial hours={recap.hours} />
                <p>{fill(text.peak, { hour: peakHour(recap.hours) })}</p>
                {recap.latest ? <p>{fill(text.latest, { date: dayName(recap.latest.date, lang), time: clock(recap.latest.minutes, lang) })}</p> : null}
              </div>
            ) : null}
          </div>
          <footer>
            <p className="recap-poster-words">
              {parts.words ? recap.words.map((word) => <span key={word.text} style={{ fontSize: `${15 + 17 * (word.count / most)}px` }}>{word.text}</span>) : null}
            </p>
            <span className="recap-seal">砚</span>
          </footer>
        </div>
      </div>
    </div>
  )
}
