import { useMemo } from 'react'
import { fill } from '../../usage/profile-text'
import { dayName } from '../recap-format'
import { blackHoleScene } from '../scenes/black-hole'
import { SceneCanvas } from '../scenes/SceneCanvas'
import type { PageProps } from './page'

export function DaysPage({ data: { recap, material }, lang, text, frozen }: PageProps) {
  const { days, busiest } = recap
  const scene = useMemo(() => blackHoleScene(days.map((day) => day.count), days.findIndex((day) => day.date === busiest?.date)), [days, busiest])
  const quote = material.moments.busiest
  return (
    <>
      <SceneCanvas create={scene} frozen={frozen} fallback={busiest?.count ?? ''} />
      {busiest ? (
        <div className="recap-void">
          <h2>{fill(text.busiestDay, { date: dayName(busiest.date, lang) })}</h2>
          <p><b>{busiest.count}</b>{text.posterSaid}</p>
          {quote ? <q>{quote.text}</q> : null}
        </div>
      ) : null}
    </>
  )
}
