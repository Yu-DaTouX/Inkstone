import { useMemo } from 'react'
import { fill } from '../../usage/profile-text'
import { dayName } from '../recap-format'
import { dawnScene } from '../scenes/dawn'
import { SceneCanvas } from '../scenes/SceneCanvas'
import { readFamily, type PageProps } from './page'

export function OpenPage({ data: { recap, material }, lang, text, frozen }: PageProps) {
  const scene = useMemo(() => dawnScene(String(recap.year), (px) => `700 ${px}px ${readFamily()}`), [recap.year])
  const first = material.moments.first
  return (
    <>
      <SceneCanvas create={scene} frozen={frozen} fallback={recap.year} />
      <h2 className="sr-only">{recap.year}</h2>
      <div className="recap-dawn">
        <p>{fill(text.first, { date: dayName(recap.from, lang) })}</p>
        {first ? <q>{first.text}</q> : null}
      </div>
    </>
  )
}
