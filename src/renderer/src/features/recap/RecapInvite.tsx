import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../../i18n'
import { loadSerif } from '../../lib/appearance-v3'
import { popModal, pushModal } from '../../lib/modalLayer'
import { useStore } from '../../state/store'
import { Button, CloseButton, showToast, useReducedMotion } from '../../ui'
import { fill } from '../usage/profile-text'
import { Drips } from './Drips'
import { LetterModel } from './LetterModel'
import type { RecapData } from './recap-data'
import { letterPrompt } from './letter-prompt'
import { openLetter, useLetter, useLetterModel, writeLetter } from './recap-letter'
import { recapText } from './recap-text'
import { YearRecap } from './YearRecap'
import './recap-invite.css'

const OPEN_MS = 2300
const GROW_MS = 620
const TILT_DEG = 7

type Stage = 'sealed' | 'opening' | 'growing' | 'show'

export function RecapInvite({ data, onSeen, onClose }: { data: RecapData; onSeen: () => void; onClose: () => void }) {
  const { recap } = data
  const { lang } = useI18n()
  const text = recapText(lang)
  const reduced = useReducedMotion()
  const [stage, setStage] = useState<Stage>('sealed')
  const scene = useRef<HTMLDivElement>(null)
  const seal = useRef<HTMLButtonElement>(null)
  const source = useLetterModel(data.material.models)
  const written = useLetter((s) => s.year === recap.year && s.letter !== null)
  const [picking, setPicking] = useState(false)

  useEffect(() => {
    void loadSerif()
    openLetter(recap.year)
    onSeen()
  }, [onSeen, recap.year])

  useEffect(() => {
    const token = Symbol('recap-invite')
    const before = document.activeElement
    pushModal(token)
    seal.current?.focus({ preventScroll: true })
    return () => {
      popModal(token)
      // 节目自己收尾时会先把焦点还给信封，等它结束再还给原来的地方
      window.setTimeout(() => { if (before instanceof HTMLElement) before.focus() }, 0)
    }
  }, [])

  const later = useCallback(() => {
    onClose()
    showToast(text.inviteLater)
  }, [onClose, text])

  const unseal = (withLetter: boolean): void => {
    if (withLetter && !written && source.choice) void writeLetter(source.choice, source.name, letterPrompt(data, lang))
    setStage(reduced ? 'show' : 'opening')
  }
  const setup = (): void => {
    onClose()
    useStore.getState().openSettings('models')
  }

  useEffect(() => {
    if (stage === 'show' || picking) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') later()
      else if (event.key === 'Tab') {
        const stops = [...(scene.current?.querySelectorAll<HTMLElement>('button:not([disabled])') ?? [])]
        const at = stops.indexOf(document.activeElement as HTMLElement)
        stops.at((at + (event.shiftKey ? -1 : 1)) % stops.length)?.focus()
      } else return
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [stage, picking, later])

  useEffect(() => {
    if (stage !== 'opening' && stage !== 'growing') return
    const timer = window.setTimeout(() => setStage(stage === 'opening' ? 'growing' : 'show'), stage === 'opening' ? OPEN_MS : GROW_MS)
    return () => window.clearTimeout(timer)
  }, [stage])

  const tilt = (event: PointerEvent<HTMLDivElement>): void => {
    if (reduced || stage !== 'sealed') return
    const { currentTarget: box } = event
    box.style.setProperty('--tilt-y', `${((event.clientX / window.innerWidth - 0.5) * 2 * TILT_DEG).toFixed(2)}deg`)
    box.style.setProperty('--tilt-x', `${((0.5 - event.clientY / window.innerHeight) * 2 * TILT_DEG).toFixed(2)}deg`)
  }

  return (
    <>
      {createPortal(
        <div ref={scene} className="recap-invite" role="dialog" aria-modal="true" aria-label={fill(text.title, { year: recap.year })} data-stage={stage} onPointerMove={tilt} data-testid="recap-invite">
          <div className="recap-envelope">
            <div className="recap-envelope-back" />
            <div className="recap-envelope-card">
              <Drips recap={recap} lang={lang} />
              <p className="recap-envelope-year">{recap.year}</p>
              <p>{fill(text.inviteCard, { n: recap.messages.toLocaleString(lang) })}</p>
            </div>
            <svg className="recap-envelope-front" viewBox="0 0 480 310" aria-hidden="true">
              <path data-fold="side" d="M0 0 L232 172 L0 310 Z M480 0 L248 172 L480 310 Z" />
              <path data-fold="bottom" d="M0 310 L222 152 Q240 140 258 152 L480 310 Z" />
            </svg>
            <p className="recap-envelope-to">{fill(text.inviteTo, { year: recap.year })}</p>
            <div className="recap-envelope-flap">
              <svg viewBox="0 0 480 196" aria-hidden="true"><path d="M0 0 H480 L260 184 Q240 200 220 184 Z" /></svg>
              <span className="recap-envelope-seal" aria-hidden="true">砚</span>
            </div>
            <button ref={seal} type="button" className="recap-envelope-open" aria-label={text.inviteOpen} disabled={stage !== 'sealed'} onClick={() => unseal(true)} data-testid="recap-invite-open" />
          </div>
          <div className="recap-invite-pen" inert={stage !== 'sealed'}>
            {source.choice && !written ? (
              <>
                <div><span>{text.invitePen}</span><LetterModel source={source} text={text} open={picking} onOpenChange={setPicking} onSetup={setup} /></div>
                <p>{text.inviteSends}</p>
                <Button variant="ghost" size="sm" onPress={() => unseal(false)} data-testid="recap-invite-plain">{text.invitePlain}</Button>
              </>
            ) : <span>{text.inviteOpen}</span>}
          </div>
          <CloseButton className="recap-invite-close" onPress={later} aria-label={text.close} />
        </div>,
        document.body
      )}
      {stage === 'show' ? <YearRecap loaded={data} onClose={onClose} /> : null}
    </>
  )
}
