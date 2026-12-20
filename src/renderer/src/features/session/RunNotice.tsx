import type { JSX } from 'react'
import { useT } from '../../i18n'
import { useStore } from '../../state/store'
import { Button, ScrambleText, ShimmerText, StatusDot, TermSpinner } from '../../ui'
import { CONNECT_TIMEOUT_RE } from '../../../../shared/model-errors'
import { formatDuration } from '../../../../shared/duration'
import { compactionRunningText } from '../../state/compaction-view'
import { useSessionText } from './text'
import { useTurnActivity, useWorkingLine } from './run-status'
import { activityKey, useStatusCopy } from './live-activity'
import type { StatusCopyGroup, StatusCopyVars } from '../../../../shared/status-copy'
import { GROUP_ANIMATION } from '../../../../shared/pixel-animations'
import type { WorkingKind } from './working-line-model'

const ACT_KIND: Record<WorkingKind, string> = {
  stopping: 'stop',
  waiting: 'retry',
  retrying: 'retry',
  compacting: 'run',
  tool: 'run',
  thinking: 'run',
  thought: 'run',
  responding: 'run',
  working: 'run',
  sending: 'run'
}

const LINE_GROUP: Record<WorkingKind, StatusCopyGroup> = {
  stopping: 'stopping',
  waiting: 'waiting',
  retrying: 'retrying',
  compacting: 'compacting',
  tool: 'work',
  thinking: 'think',
  thought: 'work',
  responding: 'reply',
  working: 'work',
  sending: 'awaitReply'
}

const SHIMMER: ReadonlySet<WorkingKind> = new Set<WorkingKind>(['compacting', 'tool', 'thinking', 'responding', 'working', 'sending', 'stopping'])

export function LiveRunNotice({ hasProcess = false, preReply }: { hasProcess?: boolean; preReply?: 'waiting' | 'thinking' }): JSX.Element | null {
  const t = useT()
  const tt = useSessionText()
  const line = useWorkingLine()
  const turnActivity = useTurnActivity()
  const abortRetry = useStore((s) => s.abortRetry)
  const compaction = useStore((s) => s.session?.compaction)
  const scramble = line?.kind === 'working' && preReply
  const activity = line?.kind === 'working' && !scramble ? turnActivity : null
  const elapsed = line && line.elapsedMs !== null ? formatDuration(line.elapsedMs) : null
  const group: StatusCopyGroup | null = !line ? null
    : scramble ? (scramble === 'thinking' ? 'think' : 'awaitReply')
    : activity ? activity.group
    : LINE_GROUP[line.kind]
  const vars: StatusCopyVars = { ...activity?.vars, elapsed, tokens: line?.tokens ?? undefined, n: line?.vars?.n, m: line?.vars?.m, s: line?.vars?.s }
  const copy = useStatusCopy(group, vars, activity ? activityKey(activity) : group)
  if (!line) return null
  if (line.kind === 'compacting' && compaction?.status === 'running') return null
  // 等你处理时过程组已换成暂停图标、步骤行标「等你回答」，底部另有问答/审批卡，这里不再重复。
  if ((line.kind === 'working' || line.kind === 'waiting') && hasProcess) return null
  const quiet = line.quiet && !activity
  const text = copy?.text ?? (line.textKey ? tt(line.textKey, line.vars) : compactionRunningText(t, compaction))
  const spinner = group ? GROUP_ANIMATION[group] : 'orbit'
  return (
    <div
      className="v3-act"
      data-kind={ACT_KIND[line.kind]}
      data-working={line.kind}
      data-quiet={quiet || undefined}
      data-activity={activity?.kind}
      data-copy={group ?? undefined}
      data-testid="v3-turn-activity"
    >
      {line.kind === 'waiting' ? <StatusDot kind="awaiting" /> : <TermSpinner variant={spinner} data-testid="v3-act-spin" />}
      <span className="v3-act-text" role="status" aria-live="polite" title={line.error}>
        <span className="sr-only">{copy?.label ?? text}</span>
        <span aria-hidden="true">
          {scramble ? <ScrambleText text={text} /> : <ShimmerText active={!quiet && SHIMMER.has(line.kind)}>{text}</ShimmerText>}
        </span>
      </span>
      {elapsed && !text.includes(elapsed) ? <span className="v3-act-time" data-testid="v3-working-elapsed">{elapsed}</span> : null}
      {line.kind === 'retrying' && line.error ? <span className="v3-act-time" data-testid="v3-retry-reason" title={line.error}>{CONNECT_TIMEOUT_RE.test(line.error) ? tt('errHintConnectTimeout') : line.error}</span> : null}
      {line.kind === 'retrying' ? (
        <Button size="sm" variant="ghost" onPress={() => void abortRetry()} data-testid="v3-stop-retry">
          {t('chat.stopRetry')}
        </Button>
      ) : null}
    </div>
  )
}

export function PendingRunNotice(): JSX.Element | null {
  return (
    <div className="v3-msg assistant" data-testid="v3-pending">
      <LiveRunNotice preReply="waiting" />
    </div>
  )
}
