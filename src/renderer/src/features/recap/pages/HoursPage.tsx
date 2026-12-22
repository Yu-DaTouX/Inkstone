import { useMemo, type CSSProperties } from 'react'
import { fill } from '../../usage/profile-text'
import { clock, dayName, peakHour } from '../recap-format'
import { animeSkyScene } from '../scenes/anime-sky'
import { seeded } from '../scenes/gl-kit'
import { SceneCanvas } from '../scenes/SceneCanvas'
import type { PageProps } from './page'

const WIDTH = 1600
const HEIGHT = 600
const GROUND = 430
const TALLEST = 300
const COLUMN = 52
const LEFT = (WIDTH - COLUMN * 24) / 2

// 24 个钟头是 24 栋楼，话越多楼越高、亮着的窗也越多
function Skyline({ hours, peak }: { hours: readonly number[]; peak: number }) {
  const city = useMemo(() => {
    const random = seeded(24)
    const most = Math.max(1, ...hours)
    return hours.map((count, hour) => {
      const share = count / most
      const height = 26 + share * TALLEST
      const rows = Math.floor((height - 14) / 15)
      const windows = Array.from({ length: Math.max(0, rows) * 3 }, (_, i) => ({ x: 8 + (i % 3) * 13, y: 12 + Math.floor(i / 3) * 15, lit: random() < 0.2 + share * 0.72, cool: random() < 0.16 }))
      return { hour, height, windows, roof: random() }
    })
  }, [hours])
  return (
    <g>
      {city.map(({ hour, height, windows, roof }) => (
        <g key={hour} className="recap-anime-tower" data-peak={hour === peak || undefined} transform={`translate(${LEFT + hour * COLUMN} ${GROUND - height})`} style={{ '--order': Math.abs(hour - peak) } as CSSProperties}>
          <g>
            <rect width={COLUMN - 5} height={height + 100} />
            <rect className="recap-anime-side" x={COLUMN - 13} width="8" height={height + 100} />
            {roof > 0.62 ? <path d={`M${COLUMN / 2 - 3} 0V-26M${COLUMN / 2 - 9} -14H${COLUMN / 2 + 3}`} /> : roof > 0.3 ? <rect x="8" y="-9" width="16" height="9" /> : null}
            {windows.map((window, i) => (window.lit ? <rect key={i} className="recap-anime-window" data-cool={window.cool || undefined} x={window.x} y={window.y} width="8" height="9" /> : null))}
          </g>
        </g>
      ))}
    </g>
  )
}

export function HoursPage({ data: { recap, material }, lang, text, frozen }: PageProps) {
  const peak = peakHour(recap.hours)
  const scene = useMemo(() => animeSkyScene(peak), [peak])
  const late = recap.latest && fill(text.latest, { date: dayName(recap.latest.date, lang), time: clock(recap.latest.minutes, lang) })
  return (
    <>
      <SceneCanvas create={scene} frozen={frozen} fallback="" />
      <svg className="recap-anime" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="xMidYMax slice" aria-hidden="true">
        <Skyline hours={recap.hours} peak={peak} />
        <g className="recap-anime-near">
          <path d="M-40 600V470Q180 418 420 440T860 446T1240 424T1640 452V600Z" />
          <path className="recap-anime-wire" d="M-20 268Q190 320 372 262M-20 290Q190 344 372 284M372 262Q800 372 1330 236M372 284Q800 396 1330 258M1330 236Q1480 276 1640 226M1330 258Q1480 298 1640 248" />
          <path d="M366 240h12v220h-12zM336 258h72v6h-72zM344 280h56v5h-56zM1323 212h14v240h-14zM1288 232h84v7h-84zM1298 254h64v6h-64z" />
          <g transform="translate(-992 4)">
            <path d="M1062 432c-2-16 6-27 17-29-5-3-8-8-8-14 0-9 7-16 16-16s16 7 16 16c0 3-1 6-2 8 5 3 8 9 9 17l6 1c5 1 6 6 4 10l-3 9 16 1c4 0 6 6 2 8h-66c-4 0-6-4-7-11z" />
            <path d="M1156 442c-3-13 3-22 11-26l1-10 5 5h5l5-5 1 11c2 5 1 9-1 12l3 13c8 1 12-5 11-13 0-4 5-5 6-1 2 12-5 20-16 20h-26c-3 0-4-2-5-6z" />
          </g>
        </g>
        <g className="recap-anime-hours">{[0, 6, 12, 18, 23].map((hour) => <text key={hour} x={LEFT + (hour + 0.45) * COLUMN} y={GROUND + 36}>{hour}</text>)}</g>
      </svg>
      <h2 className="recap-anime-title" lang={lang}>{fill(text.peak, { hour: peak })}</h2>
      <div className="recap-anime-sub">
        {material.moments.latest ? <q>{material.moments.latest.text}</q> : null}
        {late ? <p>{late}</p> : null}
      </div>
    </>
  )
}
