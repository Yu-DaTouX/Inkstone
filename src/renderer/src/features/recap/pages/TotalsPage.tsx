import { useMemo } from 'react'
import { fill } from '../../usage/profile-text'
import { roughNumber } from '../recap-format'
import { SceneCanvas } from '../scenes/SceneCanvas'
import { skyLanternScene } from '../scenes/sky-lanterns'
import { readFamily, type PageProps } from './page'

const RIBS = [6, 19, 30, 38]

function RedLantern() {
  return (
    <svg className="recap-red-lantern" viewBox="0 0 120 250" aria-hidden="true">
      <defs>
        <radialGradient id="recap-lantern-glow" cx="50%" cy="58%" r="60%">
          <stop offset="0" stopColor="#ffb04a" />
          <stop offset="0.45" stopColor="#ee3a1c" />
          <stop offset="1" stopColor="#8c0c10" />
        </radialGradient>
      </defs>
      <path className="recap-red-lantern-cord" d="M60 0V66M60 152V172" />
      <ellipse cx="60" cy="108" rx="52" ry="42" fill="url(#recap-lantern-glow)" />
      {RIBS.map((rx) => <ellipse key={rx} className="recap-red-lantern-rib" cx="60" cy="108" rx={rx} ry="42" />)}
      <path className="recap-red-lantern-cap" d="M38 62h44v9H38zM38 145h44v9H38z" />
      <path className="recap-red-lantern-tassel" d="M53 170h14l3 8H50zM51 180v58M55 180v66M60 180v62M65 180v68M69 180v57" />
    </svg>
  )
}

export function TotalsPage({ data: { recap }, lang, text, frozen }: PageProps) {
  const said = recap.messages.toLocaleString('en-US')
  const scene = useMemo(() => skyLanternScene(said, (px) => `700 ${px}px ${readFamily()}`), [said])
  const facts = [
    [recap.sessions.toLocaleString(lang), text.slotSessions],
    [roughNumber(recap.chars, lang), text.slotChars],
    [roughNumber(recap.replies, lang), text.slotReplies],
    [String(recap.longestStreak), text.slotStreak]
  ]
  return (
    <>
      <SceneCanvas create={scene} frozen={frozen} fallback={said} />
      <RedLantern /><RedLantern /><RedLantern />
      <div className="recap-feast">
        <h2><span className="sr-only">{said} </span>{fill(text.messages, { days: recap.activeDays })}</h2>
        <dl>{facts.map(([value, label]) => <div key={label}><dd>{value}</dd><dt>{label}</dt></div>)}</dl>
      </div>
    </>
  )
}
