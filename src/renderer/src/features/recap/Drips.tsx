import type { YearRecap } from '../../../../shared/year-recap'
import { monthName, recapMonths } from './recap-format'

const DRIP_WIDTH = 1040
const DRIP_HEIGHT = 168

export function Drips({ recap, lang }: { recap: YearRecap; lang: string }) {
  const max = Math.max(1, ...recap.days.map((day) => day.count))
  const step = DRIP_WIDTH / recap.days.length
  const wide = Math.min(5, step * 0.56)
  return (
    <svg className="recap-drips" viewBox={`0 -26 ${DRIP_WIDTH} ${DRIP_HEIGHT + 34}`} aria-hidden="true">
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
