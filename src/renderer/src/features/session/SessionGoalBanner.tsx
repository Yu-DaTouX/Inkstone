import { useEffect, useState, type ReactElement } from 'react'
import { defineLabels } from '../../i18n/define-labels'
import { useI18n } from '../../i18n'
import { useStore } from '../../state/store'
import { composerSubmitIdentity, sameComposerView } from '../../state/composer-recovery'
import { Button, TextField } from '../../ui'
import { goalStatus } from '../../../../shared/goal-banner'
import { useGoalBanner } from './goal-banner-store'
import './goal-banner.css'

const [zh, en] = defineLabels({
  titlePlaceholder: ['会话目标', 'Session goal'],
  save: ['设定目标', 'Set goal'],
  cancel: ['取消', 'Cancel'],
  pending: ['待生效', 'Pending'],
  pendingTip: ['发出第一条消息后生效', 'Takes effect after the first message'],
  active: ['目标进行中', 'Goal active'],
  paused: ['已暂停', 'Paused'],
  completed: ['目标已达成', 'Goal met'],
  pause: ['暂停', 'Pause'],
  resume: ['继续', 'Resume'],
  done: ['完成', 'Done'],
  clear: ['清除', 'Clear']
})

export function SessionGoalBanner(): ReactElement | null {
  const { lang } = useI18n()
  const text = lang === 'en-US' ? en : zh
  const sessionId = useStore((s) => s.session?.sessionId ?? null)
  const messages = useStore((s) => s.messages)

  const composerOpen = useGoalBanner((s) => s.composerOpen)
  const pendingFor = useGoalBanner((s) => s.pendingFor)
  const pendingHere = useStore((s) => !!pendingFor && sameComposerView(s, pendingFor))
  const storedPending = useGoalBanner((s) => s.pending)
  const pending = pendingHere ? storedPending : null
  const bySession = useGoalBanner((s) => s.bySession)
  const setGoal = useGoalBanner((s) => s.setGoal)
  const closeComposer = useGoalBanner((s) => s.closeComposer)
  const bindIfPending = useGoalBanner((s) => s.bindIfPending)
  const togglePause = useGoalBanner((s) => s.togglePause)
  const completeGoal = useGoalBanner((s) => s.completeGoal)
  const clearGoal = useGoalBanner((s) => s.clearGoal)

  const [draftTitle, setDraftTitle] = useState('')

  // 空会话预埋的目标在会话建立后自动绑定
  useEffect(() => {
    if (sessionId && messages.length > 0 && pending) {
      bindIfPending(sessionId)
    }
  }, [bindIfPending, messages.length, pending, sessionId])

  const goal = sessionId ? bySession[sessionId] ?? (messages.length === 0 ? pending : null) : pending

  if (!composerOpen && !goal) return null

  if (composerOpen) {
    const submit = (): void => {
      if (!draftTitle.trim()) return
      setGoal({
        sessionId: messages.length > 0 ? sessionId : null,
        title: draftTitle,
        pendingFor: composerSubmitIdentity(useStore.getState())
      })
      setDraftTitle('')
    }
    return (
      <div className="goal-banner goal-banner-editor" data-testid="goal-banner-editor">
        <TextField
          className="goal-banner-input"
          aria-label={text.titlePlaceholder}
          value={draftTitle}
          placeholder={text.titlePlaceholder}
          onChange={setDraftTitle}
          onKeyDown={(e) => {
            e.continuePropagation()
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter') submit()
            if (e.key === 'Escape') closeComposer()
          }}
          autoFocus
        />
        <div className="goal-banner-actions">
          <Button size="sm" variant="primary" isDisabled={!draftTitle.trim()} onPress={submit}>{text.save}</Button>
          <Button size="sm" variant="ghost" onPress={closeComposer}>{text.cancel}</Button>
        </div>
      </div>
    )
  }

  if (!goal) return null
  const status = goalStatus(goal)

  return (
    <div className="goal-banner" data-status={status} data-testid="session-goal-banner">
      <div className="goal-banner-main">
        <span className="goal-banner-badge" title={status === 'pending' ? text.pendingTip : undefined}>{text[status]}</span>
        <span className="goal-banner-title" title={goal.title}>{goal.title}</span>
      </div>
      <div className="goal-banner-actions">
        {status !== 'completed' ? (
          <>
            <Button size="sm" variant="ghost" onPress={() => togglePause(goal.sessionId)}>
              {goal.paused ? text.resume : text.pause}
            </Button>
            <Button size="sm" variant="ghost" onPress={() => completeGoal(goal.sessionId)}>{text.done}</Button>
          </>
        ) : null}
        <Button size="sm" variant="ghost" onPress={() => clearGoal(goal.sessionId)}>{text.clear}</Button>
      </div>
    </div>
  )
}
