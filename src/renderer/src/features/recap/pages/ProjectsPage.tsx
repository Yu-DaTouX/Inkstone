import type { CSSProperties } from 'react'
import { fill } from '../../usage/profile-text'
import { monthName, recapMonths, treemap, weekdayName } from '../recap-format'
import type { PageProps } from './page'

const BLOCKS = ['red', 'paper', 'yellow', 'blue', 'white', 'black', 'paper', 'red']
const DISCS: ReadonlyArray<readonly [x: number, y: number]> = [[27, 17], [71, 15], [47, 37], [84, 45], [22, 56], [58, 69], [26, 87]]
const RINGS = [['blue', 'yellow', 'red'], ['red', 'paper', 'blue'], ['yellow', 'black', 'paper'], ['black', 'red', 'yellow'], ['blue', 'paper', 'black'], ['red', 'yellow', 'white'], ['yellow', 'blue', 'red']]

// 左边按句数切成色块，右边七个圆是一周七天
export function ProjectsPage({ data: { recap, material }, lang, text }: PageProps) {
  // 不分项目的人改看月份
  const byProject = material.projects.length > 1
  const blocks = byProject ? material.projects : recapMonths(recap.days).map((month) => ({ name: monthName(month.month, lang), messages: month.count }))
  const cells = treemap(blocks.map((block) => block.messages))
  const most = Math.max(1, ...recap.weekdays)
  const top = recap.weekdays.indexOf(most)
  return (
    <div className="recap-abstract">
      <svg className="recap-abstract-lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <path d="M58 0 100 74M62 100 96 0M55 34 100 24M56 82 100 96" />
        <path data-arc="" d="M60 62A22 40 0 0 1 98 60" />
      </svg>
      <div className="recap-abstract-blocks">
        {blocks.map((block, i) => {
          const { x, y, width, height } = cells[i]
          const count = block.messages.toLocaleString(lang)
          return (
            <section key={block.name} data-block={BLOCKS[i % BLOCKS.length]} style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${width * 100}%`, height: `${height * 100}%`, '--digits': count.length, '--order': i } as CSSProperties}>
              <h3>{block.name}</h3>
              <p>{count}</p>
            </section>
          )
        })}
      </div>
      <ol className="recap-abstract-week">
        {recap.weekdays.map((count, day) => (
          <li key={day} data-top={day === top || undefined} style={{ left: `${DISCS[day][0]}%`, top: `${DISCS[day][1]}%`, '--size': count / most, '--order': day } as CSSProperties}>
            {RINGS[day].map((ring) => <i key={ring} data-block={ring} />)}
            <span>{weekdayName(day, lang)}</span>
          </li>
        ))}
      </ol>
      <h2>
        {fill(byProject ? text.projects : text.onlySessions, { n: recap.sessions.toLocaleString(lang), projects: material.projects.length })}
        <small>{fill(text.weekday, { day: weekdayName(top, lang, 'long') })}</small>
      </h2>
    </div>
  )
}
