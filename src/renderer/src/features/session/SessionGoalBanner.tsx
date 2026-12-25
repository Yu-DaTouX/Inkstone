import { useEffect, useRef, useState, type ReactElement } from 'react'
import { defineLabels } from '../../i18n/define-labels'
import { useI18n } from '../../i18n'
import { useStore } from '../../state/store'
import { Button } from '../../ui'
import { evaluateGoalBudget } from '../../../../shared/goal-banner'
import { useGoalBanner } from './goal-banner-store'
import './goal-banner.css'

const [zh, en] = defineLabels({
  titlePlaceholder: ['输入会话目标（空会话可在发第一条消息前预埋）', 'Session goal (can be pre-staged before the first message)'],
  maxChecks: ['最多检查轮数', 'Max checks'],
  maxTokens: ['Token 预算 (K)', 'Token budget (K)'],
  save: ['设定目标', 'Set goal'],
  cancel: ['取消', 'Cancel'],
  pending: ['待生效（首条消息后自动绑定）', 'Pending (binds on first message)'],
  active: ['目标进行中', 'Goal active'],
  paused: ['已暂停', 'Paused'],
  budgetReached: ['已达预算上限', 'Budget reached'],
  completed: ['目标已达成', 'Goal met'],
  checks: ['检查', 'Checks'],
  tokens: ['预算', 'Tokens'],
  pause: ['暂停', 'Pause'],
  resume: ['继续', 'Resume'],
  raise: ['提高预算', 'Raise budget'],
  done: ['完成', 'Done'],
  clear: ['清除', 'Clear']
})

export function SessionGoalBanner(): ReactElement | null {
  const { lang } = useI18n()
  const text = lang === 'en-US' ? en : zh
  const sessionId = useStore((s) => s.session?.sessionId ?? null)
  const messages = useStore((s) => s.messages)
  const sessionTokens = useStore((s) => s.stats?.tokens?.total ?? 0)
  const isRunning = useStore((s) => s.session?.isStreaming === true || s.session?.isAgentRunning === true)

  const composerOpen = useGoalBanner((s) => s.composerOpen)
  const pending = useGoalBanner((s) => s.pending)
  const bySession = useGoalBanner((s) => s.bySession)
  const setGoal = useGoalBanner((s) => s.setGoal)
  const closeComposer = useGoalBanner((s) => s.closeComposer)
  const bindIfPending = useGoalBanner((s) => s.bindIfPending)
  const noteCheck = useGoalBanner((s) => s.noteCheck)
  const togglePause = useGoalBanner((s) => s.togglePause)
  const raiseBudget = useGoalBanner((s) => s.raiseBudget)
  const completeGoal = useGoalBanner((s) => s.completeGoal)
  const clearGoal = useGoalBanner((s) => s.clearGoal)

  const [draftTitle, setDraftTitle] = useState('')
  const [draftChecks, setDraftChecks] = useState('8')
  const [draftTokensK, setDraftTokensK] = useState('200')

  // 空会话预埋的目标在会话建立后自动绑定
  useEffect(() => {
    if (sessionId && messages.length > 0 && pending) {
      bindIfPending(sessionId, sessionTokens)
    }
  }, [bindIfPending, messages.length, pending, sessionId, sessionTokens])

  // 每轮助手运行结束自动计入一次检查
  const wasRunning = useRef(false)
  useEffect(() => {
    if (wasRunning.current && !isRunning && sessionId) {
      noteCheck(sessionId)
    }
    wasRunning.current = isRunning
  }, [isRunning, noteCheck, sessionId])

  const goal = sessionId ? bySession[sessionId] ?? (messages.length === 0 ? pending : null) : pending

  if (!composerOpen && !goal) return null

  if (composerOpen) {
    const submit = (): void => {
      if (!draftTitle.trim()) return
      const checks = Number(draftChecks)
      const tokensK = Number(draftTokensK)
      setGoal({
        sessionId: messages.length > 0 ? sessionId : null,
        title: draftTitle,
        maxChecks: Number.isFinite(checks) && checks > 0 ? checks : 0,
        maxTokens: Number.isFinite(tokensK) && tokensK > 0 ? tokensK * 1000 : 0,
        baselineTokens: sessionTokens
      })
      setDraftTitle('')
    }
    return (
      <div className="goal-banner goal-banner-editor" data-testid="goal-banner-editor">
        <input
          className="goal-banner-input"
          value={draftTitle}
          placeholder={text.titlePlaceholder}
          onChange={(e) => setDraftTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit()
            if (e.key === 'Escape') closeComposer()
          }}
          autoFocus
        />
        <label className="goal-banner-field">
          <span>{text.maxChecks}</span>
          <input type="number" min={0} max={99} value={draftChecks} onChange={(e) => setDraftChecks(e.target.value)} />
        </label>
        <label className="goal-banner-field">
          <span>{text.maxTokens}</span>
          <input type="number" min={0} max={9999} value={draftTokensK} onChange={(e) => setDraftTokensK(e.target.value)} />
        </label>
        <div className="goal-banner-actions">
          <Button size="sm" variant="primary" isDisabled={!draftTitle.trim()} onPress={submit}>{text.save}</Button>
          <Button size="sm" variant="ghost" onPress={closeComposer}>{text.cancel}</Button>
        </div>
      </div>
    )
  }

  if (!goal) return null
  const evalState = evaluateGoalBudget(goal, sessionTokens)
  const statusLabel =
    evalState.status === 'pending'
      ? text.pending
      : evalState.status === 'budget_reached'
        ? text.budgetReached
        : evalState.status === 'paused'
          ? text.paused
          : evalState.status === 'completed'
            ? text.completed
            : text.active

  return (
    <div className="goal-banner" data-status={evalState.status} data-testid="session-goal-banner">
      <div className="goal-banner-main">
        <span className="goal-banner-badge">{statusLabel}</span>
        <span className="goal-banner-title" title={goal.title}>{goal.title}</span>
        {goal.maxChecks > 0 ? (
          <span className="goal-banner-metric ui-meta-num">
            {text.checks} {goal.checksDone}/{goal.maxChecks}
          </span>
        ) : null}
        {goal.maxTokens > 0 ? (
          <span className="goal-banner-metric ui-meta-num">
            {text.tokens} {Math.round(evalState.usedTokens / 1000)}K/{Math.round(goal.maxTokens / 1000)}K
          </span>
        ) : null}
      </div>
      <div className="goal-banner-actions">
        {evalState.status === 'budget_reached' ? (
          <Button size="sm" variant="secondary" onPress={() => raiseBudget(goal.sessionId)}>{text.raise}</Button>
        ) : evalState.status !== 'completed' ? (
          <Button size="sm" variant="ghost" onPress={() => togglePause(goal.sessionId)}>
            {goal.paused ? text.resume : text.pause}
          </Button>
        ) : null}
        {evalState.status !== 'completed' ? (
          <Button size="sm" variant="ghost" onPress={() => completeGoal(goal.sessionId)}>{text.done}</Button>
        ) : null}
        <Button size="sm" variant="ghost" onPress={() => clearGoal(goal.sessionId)}>{text.clear}</Button>
      </div>
    </div>
  )
}
