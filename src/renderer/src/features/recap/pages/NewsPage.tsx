import type { CSSProperties } from 'react'
import { fill } from '../../usage/profile-text'
import { deedsOf, splitLetter } from '../letter-prompt'
import { dayName } from '../recap-format'
import { useLetter } from '../recap-letter'
import type { PageProps } from './page'

const DOTS_X = 92
const DOTS_Y = 40
const BLANKS = 6

// 头条配图：网点印的日出与远山
const HALFTONE = Array.from({ length: DOTS_X * DOTS_Y }, (_, i) => {
  const col = i % DOTS_X
  const row = Math.floor(i / DOTS_X)
  const x = col + (row % 2) / 2
  const sun = Math.hypot(x - 60, (row - 19) * 1.05)
  const ridge = 25 - Math.sin(x * 0.11 + 1) * 4 - Math.sin(x * 0.29) * 1.6
  const near = 33 - Math.sin(x * 0.07 + 3) * 4
  const ink = row > near ? 0.98 : row > ridge ? 0.44 + (row - ridge) * 0.02 : sun < 10 ? 0.04 : 0.62 - Math.min(0.5, 6 / sun) + row * 0.002
  const r = Math.sqrt(Math.max(0, ink)) * 0.62
  return `M${x - r} ${row}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`
}).join('')

export function NewsPage({ data, lang, text }: PageProps) {
  const { letter, writing } = useLetter()
  const deeds = deedsOf(letter ? splitLetter(letter.text).deeds : [], data.material, lang, text.newsCount)
  const [lead, ...rest] = deeds
  return (
    <article className="recap-news" key={writing ? 'press' : 'print'} data-press={writing || undefined}>
      <header>
        <p>{fill(text.newsIssue, { n: data.recap.activeDays })}</p>
        <h2>{text.newsName}</h2>
        <p>{data.recap.year} · {dayName(data.recap.to, lang)}</p>
      </header>
      {writing ? (
        <div className="recap-news-press">
          <p role="status">{text.newsPress}</p>
          {Array.from({ length: BLANKS }, (_, i) => <i key={i} style={{ '--order': i } as CSSProperties} />)}
        </div>
      ) : (
        <>
          {lead ? (
            <section className="recap-news-lead">
              <div>
                <small>{lead.when}</small>
                <h3>{lead.title}</h3>
                <p>{lead.note}</p>
              </div>
              <svg viewBox={`0 -1 ${DOTS_X} ${DOTS_Y}`} aria-hidden="true"><path d={HALFTONE} /></svg>
            </section>
          ) : null}
          <div className="recap-news-rest" data-count={rest.length}>
            {rest.map((deed) => (
              <section key={`${deed.when}${deed.title}`}>
                <small>{deed.when}</small>
                <h3>{deed.title}</h3>
                <p>{deed.note}</p>
              </section>
            ))}
          </div>
        </>
      )}
    </article>
  )
}
