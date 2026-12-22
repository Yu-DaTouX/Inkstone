import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import type { YearRecap as Recap } from '../../../../shared/year-recap'
import { useI18n } from '../../i18n'
import { loadSerif } from '../../lib/appearance-v3'
import { popModal, pushModal } from '../../lib/modalLayer'
import { CloseButton, showToast, useReducedMotion } from '../../ui'
import { fill } from '../usage/profile-text'
import { Drips } from './RecapPoster'
import { recapText } from './recap-text'
import { YearRecap } from './YearRecap'
import './recap-invite.css'

const OPEN_MS = 2300
const GROW_MS = 620
const TILT_DEG = 7

type Stage = 'sealed' | 'opening' | 'growing' | 'show'

export function RecapInvite({ recap, onSeen, onClose }: { recap: Recap; onSeen: () => void; onClose: () => void }) {
  const { lang } = useI18n()
  const text = recapText(lang)
  const reduced = useReducedMotion()
  const [stage, setStage] = useState<Stage>('sealed')
  const scene = useRef<HTMLDivElement>(null)
  const seal = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    void loadSerif()
    onSeen()
  }, [onSeen])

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

  useEffect(() => {
    if (stage === 'show') return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') later()
      else if (event.key === 'Tab') {
        const close = scene.current?.querySelector<HTMLElement>('.recap-invite-close')
        ;(document.activeElement === seal.current ? close : seal.current)?.focus()
      } else return
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [stage, later])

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
            <button ref={seal} type="button" className="recap-envelope-open" aria-label={text.inviteOpen} disabled={stage !== 'sealed'} onClick={() => setStage(reduced ? 'show' : 'opening')} data-testid="recap-invite-open" />
          </div>
          <span className="recap-invite-hint" aria-hidden="true">{text.inviteOpen}</span>
          <CloseButton className="recap-invite-close" onPress={later} aria-label={text.close} />
        </div>,
        document.body
      )}
      {stage === 'show' ? <YearRecap onClose={onClose} /> : null}
    </>
  )
}
