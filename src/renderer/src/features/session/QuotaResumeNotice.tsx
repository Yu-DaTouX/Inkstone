import { hourCycleOption } from '../../lib/time-format'
import { useEffect, useState, type JSX } from 'react'
import { QUOTA_RESUME_PROMPT } from '../../../../shared/quota-resume'
import { currentLang, useT } from '../../i18n'
import { uiText } from '../../i18n/ui-text'
import { composerSubmitIdentity } from '../../state/composer-recovery'
import { viewingSessionId } from '../../state/push-routing'
import { useStore } from '../../state/store'
import { Button } from '../../ui'
import { Card, CardActions, CardHead, CardStatus, CardTitle } from '../../ui/Card'
import { Icon } from './Icon'
import './wrap-up.css'

const MINUTE_MS = 60_000

function clockTime(at: number): string {
  return new Date(at).toLocaleTimeString(currentLang(), { hour: '2-digit', minute: '2-digit', ...hourCycleOption() })
}

function useMinuteClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return undefined
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), MINUTE_MS)
    return () => clearInterval(timer)
  }, [active])
  return now
}

export async function resumeQuotaNow(sessionId: string, expectedArmedAt?: number): Promise<boolean> {
  const initial = useStore.getState()
  if (viewingSessionId(initial) !== sessionId || initial.peekNote?.damaged === 'header') return false
  const armedAt = initial.quotaResume?.[sessionId]?.armedAt
  if (armedAt === undefined || (expectedArmedAt !== undefined && expectedArmedAt !== armedAt)) return false

  // 先激活预览会话再取消等待，避免激活失败把等待清掉却没发出去
  const noticesBeforeActivate = initial.notices
  if (!(await initial.ensureActivated(composerSubmitIdentity(initial)))) {
    const afterFail = useStore.getState()
    if (
      viewingSessionId(afterFail) === sessionId && afterFail.quotaResume?.[sessionId]?.armedAt === armedAt &&
      afterFail.peekNote?.damaged !== 'header' &&
      afterFail.notices === noticesBeforeActivate
    ) {
      afterFail.notify('error', uiText('state.error.switchFailedMessageNotSent'))
    }
    return false
  }

  const afterActivate = useStore.getState()
  if (viewingSessionId(afterActivate) !== sessionId || afterActivate.peekNote?.damaged === 'header') return false

  if (afterActivate.quotaResume?.[sessionId]?.armedAt !== armedAt) return false
  if (!(await afterActivate.cancelQuotaResume(sessionId, armedAt))) return false

  const afterCancel = useStore.getState()
  if (viewingSessionId(afterCancel) !== sessionId || afterCancel.peekNote?.damaged === 'header') return false

  const waiting = afterCancel.quotaResume?.[sessionId]
  if (waiting && waiting.armedAt !== armedAt) return false
  const noticesBeforeSend = afterCancel.notices
  const sent = await afterCancel.send(QUOTA_RESUME_PROMPT, undefined, undefined, undefined, [])
  if (!sent) {
    const afterSend = useStore.getState()
    if (viewingSessionId(afterSend) === sessionId && afterSend.notices === noticesBeforeSend) {
      afterSend.notify('error', uiText('state.error.sendFailed'))
    }
    return false
  }
  return true
}

export function QuotaResumeNotice({ sessionId }: { sessionId: string | null | undefined }): JSX.Element | null {
  'use no memo' // 时间文案读当前语言
  const t = useT()
  const wait = useStore((s) => sessionId ? s.quotaResume?.[sessionId] : undefined)
  const cancel = useStore((s) => s.cancelQuotaResume)
  const [resuming, setResuming] = useState(false)
  const visible = !!wait && !!sessionId && wait.sessionId === sessionId
  const now = useMinuteClock(visible)
  if (!visible || !wait) return null

  const minutesLeft = wait.resetAt ? Math.max(0, Math.ceil((wait.resetAt - now) / MINUTE_MS)) : null
  const left = minutesLeft === null
    ? null
    : minutesLeft >= 60
      ? t('quota.resume.leftHM', { h: Math.floor(minutesLeft / 60), m: minutesLeft % 60 })
      : t('quota.resume.leftM', { m: minutesLeft })
  const known = wait.resetAt && left
  const title = known ? t('quota.resume.title', { time: clockTime(wait.resetAt!) }) : t('quota.resume.titleUnknown')
  const tip = known ? t('quota.resume.eta', { left }) : t('quota.resume.etaUnknown')
  const resumeNow = async (): Promise<void> => {
    if (resuming) return
    setResuming(true)
    try {
      await resumeQuotaNow(sessionId, wait.armedAt)
    } finally {
      setResuming(false)
    }
  }

  return (
    <Card as="section" padding="md" className="v3-wrapup" data-pending="" aria-label={t('quota.resume.kicker')} data-testid="quota-resume-bar">
      <CardHead>
        <CardStatus tone="run" icon={<Icon name="clock" size={14} />}>{t('quota.resume.kicker')}</CardStatus>
        <CardTitle className="ui-num" role="status" aria-live="polite" title={tip}>{title}</CardTitle>
      </CardHead>
      <CardActions
        className="v3-wrapup-actions"
        lead={
          <Button variant="secondary" onPress={() => void cancel(sessionId, wait.armedAt)} data-testid="quota-resume-cancel">
            {t('quota.resume.cancelAuto')}
          </Button>
        }
      >
        <Button variant="primary" isDisabled={resuming} onPress={resumeNow} data-testid="quota-resume-now">
          {t('quota.resume.now')}
        </Button>
      </CardActions>
    </Card>
  )
}
