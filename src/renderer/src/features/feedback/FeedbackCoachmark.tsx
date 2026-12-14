import { useCallback, useEffect, useState, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import mascotUrl from '../../assets/feedback-mascot.webp'
import { useI18n } from '../../i18n'
import { Button } from '../../ui-coss/button'
import { feedbackText } from './feedback-text'
import { useFeedback } from './feedback-store'
import './feedback-coach.css'

const SEEN_KEY = 'yan.feedbackCoach.v1'
const POLL_MS = 1500
const BRAND_SELECTOR = '[data-testid="t3-sidebar-brand"]'
const BLOCKING_SELECTOR = '[role="dialog"], [role="alertdialog"]'
// 吉祥物手指在图里约 (9%, 8%) 处，按这个点对准品牌字样下沿。
const MASCOT_WIDTH = 112
const FINGER_X = 0.09 * MASCOT_WIDTH
const FINGER_Y = 0.08 * MASCOT_WIDTH

function seen(): boolean {
  try {
    return window.localStorage.getItem(SEEN_KEY) === '1'
  } catch {
    return true
  }
}

function markSeen(): void {
  try {
    window.localStorage.setItem(SEEN_KEY, '1')
  } catch {
  }
}

function brandAnchor(): DOMRect | null {
  const brand = document.querySelector<HTMLElement>(BRAND_SELECTOR)
  if (!brand) return null
  const rect = brand.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0 ? rect : null
}

export function FeedbackCoachmark({ suppressed }: { suppressed: boolean }): ReactElement | null {
  const { lang } = useI18n()
  const text = feedbackText(lang)
  const feedbackOpen = useFeedback((s) => s.open)
  const [done, setDone] = useState(() => window.yan.probeMode || seen())
  const [anchor, setAnchor] = useState<DOMRect | null>(null)

  const dismiss = useCallback((): void => {
    markSeen()
    setDone(true)
  }, [])

  useEffect(() => {
    if (feedbackOpen && !done) dismiss()
  }, [feedbackOpen, done, dismiss])

  useEffect(() => {
    if (done || suppressed) {
      setAnchor(null)
      return
    }
    const check = (): void => {
      const blocked = document.querySelector(BLOCKING_SELECTOR) !== null
      setAnchor(blocked ? null : brandAnchor())
    }
    check()
    const id = window.setInterval(check, POLL_MS)
    window.addEventListener('resize', check)
    return () => {
      window.clearInterval(id)
      window.removeEventListener('resize', check)
    }
  }, [done, suppressed])

  if (done || suppressed || !anchor) return null
  const left = anchor.left + Math.min(anchor.width * 0.4, 48) - FINGER_X
  const top = anchor.bottom + 2 - FINGER_Y
  return createPortal(
    <div className="v3-feedback-coach" data-testid="feedback-coach">
      <img className="v3-feedback-coach__mascot" src={mascotUrl} alt="" draggable={false} style={{ left, top }} />
      <div className="v3-feedback-coach__bubble" role="status" style={{ left: left + MASCOT_WIDTH - 4, top: top + 34 }}>
        <span className="v3-feedback-coach__title">{text.coachTitle}</span>
        <span className="v3-feedback-coach__body">{text.coachBody}</span>
        <span className="v3-feedback-coach__actions">
          <Button size="sm" variant="outline" onClick={dismiss} data-testid="feedback-coach-ok">{text.coachOk}</Button>
        </span>
      </div>
    </div>,
    document.body
  )
}
