import { useEffect, useRef, useState, type CSSProperties } from 'react'
import mascotUrl from '../../../assets/feedback-mascot.webp'
import { useReducedMotion } from '../../../ui'
import { fill } from '../../usage/profile-text'
import type { PageProps } from './page'

const WORD_TURN_MS = 2600
const WORD_HOLD_MS = 120

export function WordsPage({ data: { recap }, text, frozen }: PageProps) {
  const reduced = useReducedMotion()
  const [word, setWord] = useState(0)
  const [held, setHeld] = useState(false)
  const timer = useRef(0)
  const count = recap.words.length
  useEffect(() => {
    if (held || reduced || frozen || count < 2) return
    const turn = window.setInterval(() => setWord((i) => (i + 1) % count), WORD_TURN_MS)
    return () => window.clearInterval(turn)
  }, [held, reduced, frozen, count])
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const hold = (index: number, wait: number): void => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      setHeld(true)
      setWord(index)
    }, wait)
  }
  const now = recap.words[word]
  const most = recap.words[0]?.count ?? 1
  return (
    <div className="recap-comic">
      <section className="recap-comic-main">
        <div className="recap-comic-rays" />
        {now ? <h2 key={now.text} style={{ '--letters': Math.max(2, [...now.text].length) } as CSSProperties}>{now.text}</h2> : null}
        {now ? <p key={word} className="recap-comic-bubble">{fill(text.said, { n: now.count })}</p> : null}
        <img src={mascotUrl} alt="" draggable={false} />
      </section>
      {recap.phrases.slice(0, 2).map((phrase, i) => (
        <section key={phrase.text} className="recap-comic-side" data-tint={i}>
          <p className="recap-comic-bubble">{phrase.text}</p>
          <b>×{phrase.count}</b>
        </section>
      ))}
      <section className="recap-comic-words" data-recap-hold="">
        {recap.words.map((item, i) => (
          <button
            key={item.text}
            type="button"
            aria-pressed={i === word}
            aria-label={`${item.text} ${fill(text.times, { n: item.count })}`}
            style={{ '--weight': item.count / most, '--order': i } as CSSProperties}
            onPointerEnter={() => hold(i, WORD_HOLD_MS)}
            onPointerLeave={() => window.clearTimeout(timer.current)}
            onClick={() => hold(i, 0)}
          >
            {item.text}<small>{item.count}</small>
          </button>
        ))}
      </section>
    </div>
  )
}
