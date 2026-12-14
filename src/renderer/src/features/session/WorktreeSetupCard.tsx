import type { JSX } from 'react'
import { useT } from '../../i18n'
import { Check, ChevronRight, Circle } from '../../ui/icons'
import { Spinner } from '../../ui'
import { useWorktreeLaunches, useWorktreeSetups, type WorktreeLaunch, type WorktreeSetupRecord } from '../../state/worktree-setups'
import type { WorktreeSetupStepKey } from '../../../../shared/worktree-setup'
import './worktree-setup.css'

const STEP_KEYS: WorktreeSetupStepKey[] = ['repo', 'checkout', 'start']

function duration(ms: number): string {
  return ms < 1000 ? `${Math.max(0, Math.round(ms))}ms` : `${(ms / 1000).toFixed(1)}s`
}

export function WorktreeSetupCard({ sessionId, messageId }: { sessionId: string | null | undefined; messageId?: string }): JSX.Element | null {
  const launch = useWorktreeLaunches((launches) => (messageId ? Object.values(launches).find((item) => item.messageId === messageId) : undefined))
  const recordId = launch?.sessionId ?? sessionId
  const record = useWorktreeSetups((records) => (recordId ? records[recordId] : undefined))
  if (record) return <SetupDone record={record} />
  if (launch) return <SetupRunning launch={launch} />
  return null
}

function SetupRunning({ launch }: { launch: WorktreeLaunch }): JSX.Element {
  const t = useT()
  const active = STEP_KEYS.indexOf(launch.step)
  return (
    <section className="v3-worktree-setup" data-testid="v3-worktree-setup" data-state="running" aria-busy="true" aria-label={t('chat.worktreeSetup.running')}>
      <header className="v3-worktree-setup-head">
        <span className="v3-worktree-setup-title">{t('chat.worktreeSetup.running')}</span>
        {launch.branch ? <span className="v3-worktree-setup-branch" title={launch.branch}>{launch.branch}</span> : null}
      </header>
      <ol className="v3-worktree-setup-steps">
        {STEP_KEYS.map((key, index) => {
          const done = launch.steps.find((step) => step.key === key)
          const state = done ? 'done' : index === active ? 'active' : 'pending'
          return (
            <li key={key} className="v3-worktree-setup-step" data-step={key} data-state={state}>
              {state === 'done' ? <Check size={14} className="v3-worktree-setup-check" aria-hidden />
                : state === 'active' ? <Spinner size={14} className="v3-worktree-setup-spin" />
                  : <Circle size={14} className="v3-worktree-setup-check" aria-hidden />}
              <span className="v3-worktree-setup-label">{t(`chat.worktreeSetup.step.${key}`)}</span>
              {done ? <span className="v3-worktree-setup-ms">{duration(done.ms)}</span> : null}
            </li>
          )
        })}
      </ol>
    </section>
  )
}

function SetupDone({ record }: { record: WorktreeSetupRecord }): JSX.Element {
  const t = useT()
  return (
    <details className="v3-worktree-setup" data-testid="v3-worktree-setup" data-state="done">
      <summary className="v3-worktree-setup-head">
        <span className="v3-worktree-setup-title">{t('chat.worktreeSetup.title')}</span>
        <span className="v3-worktree-setup-branch" title={record.branch}>{record.branch}</span>
        <ChevronRight size={12} className="v3-worktree-setup-caret" aria-hidden />
      </summary>
      <ol className="v3-worktree-setup-steps">
        {record.steps.map((step) => (
          <li key={step.key} className="v3-worktree-setup-step" data-step={step.key}>
            <Check size={14} className="v3-worktree-setup-check" aria-hidden />
            <span className="v3-worktree-setup-label">{t(`chat.worktreeSetup.step.${step.key}`)}</span>
            <span className="v3-worktree-setup-ms">{duration(step.ms)}</span>
          </li>
        ))}
      </ol>
      <dl className="v3-worktree-setup-details">
        <dt>{t('chat.worktreeSetup.branch')}</dt>
        <dd>{record.branch}</dd>
        {record.baseBranch ? (
          <>
            <dt>{t('chat.worktreeSetup.base')}</dt>
            <dd>{record.baseBranch}</dd>
          </>
        ) : null}
        <dt>{t('chat.worktreeSetup.path')}</dt>
        <dd>{record.path}</dd>
      </dl>
    </details>
  )
}
