import type { JSX } from 'react'
import { useT } from '../../i18n'
import { Check, ChevronRight } from '../../ui/icons'
import { useWorktreeSetups } from '../../state/worktree-setups'
import './worktree-setup.css'

function duration(ms: number): string {
  return ms < 1000 ? `${Math.max(0, Math.round(ms))}ms` : `${(ms / 1000).toFixed(1)}s`
}

export function WorktreeSetupCard({ sessionId }: { sessionId: string | null | undefined }): JSX.Element | null {
  const t = useT()
  const record = useWorktreeSetups((records) => (sessionId ? records[sessionId] : undefined))
  if (!record) return null
  return (
    <section className="v3-worktree-setup" data-testid="v3-worktree-setup" aria-label={t('chat.worktreeSetup.title')}>
      <header className="v3-worktree-setup-head">
        <span className="v3-worktree-setup-title">{t('chat.worktreeSetup.title')}</span>
        <span className="v3-worktree-setup-branch" title={record.branch}>{record.branch}</span>
      </header>
      <ol className="v3-worktree-setup-steps">
        {record.steps.map((step) => (
          <li key={step.key} className="v3-worktree-setup-step" data-step={step.key}>
            <Check size={14} className="v3-worktree-setup-check" aria-hidden />
            <span className="v3-worktree-setup-label">{t(`chat.worktreeSetup.step.${step.key}`)}</span>
            <span className="v3-worktree-setup-ms">{duration(step.ms)}</span>
          </li>
        ))}
      </ol>
      <details className="v3-worktree-setup-details">
        <summary>
          <ChevronRight size={12} className="v3-worktree-setup-caret" aria-hidden />
          {t('chat.worktreeSetup.details')}
        </summary>
        <dl>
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
    </section>
  )
}
