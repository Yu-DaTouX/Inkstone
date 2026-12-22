import { useMemo, type CSSProperties } from 'react'
import { splitLetter } from '../letter-prompt'
import { useLetter } from '../recap-letter'
import { fireworksScene } from '../scenes/fireworks'
import { SceneCanvas } from '../scenes/SceneCanvas'
import { readFamily, type PageProps } from './page'

export function WishesPage({ data: { recap }, text, frozen }: PageProps) {
  const next = String(recap.year + 1)
  const scene = useMemo(() => fireworksScene(next, (px) => `700 ${px}px ${readFamily()}`), [next])
  const letter = useLetter((s) => s.letter)
  const written = letter ? splitLetter(letter.text).wishes : []
  const wishes = written.length ? written : text.wishes.split('\n')
  return (
    <>
      <SceneCanvas create={scene} frozen={frozen} fallback={next} />
      <div className="recap-wishes">
        <h2 className="sr-only">{next}</h2>
        {wishes.map((wish, i) => <p key={wish} style={{ '--order': i } as CSSProperties}>{wish}</p>)}
      </div>
    </>
  )
}
