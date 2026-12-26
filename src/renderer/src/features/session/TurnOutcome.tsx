import { useContext, useMemo, useState, type JSX } from 'react'
import { Button } from '../../ui'
import { Card, CardActions, CardHead, CardStatus, CardTitle } from '../../ui/Card'
import type { AssistantTurn } from '../../../../shared/turns'
import { TurnChanges } from './TurnChanges'
import { useStore } from '../../state/store'
import { Icon } from './Icon'
import { TranslatedMarkdown } from './TranslatedMarkdown'
import { AutoTranslateScope } from './session-translate'
import { useSessionText } from './text'
import { useThinkingTranslation } from './thinking-translate'
import { decisionTitle, isYesNoQuestion, outcomeFiles, replyFileLinks, type DecisionOutcome } from './turn-outcome'
import { parseUserInline } from './user-text'
import type { TurnChanges as TurnChangeSet } from './turn-changes'
import './wrap-up.css'
import './turn-outcome.css'

const OUTCOME_TEXT = { failed: 'decisionFailed', stopped: 'decisionStopped' } as const

export function DecisionBlock({ question, sourceCwd, sessionId, messageId, answer, outcome = null, arrive = false, readOnly = false }: {
  arrive?: boolean
  readOnly?: boolean
  question: string
  sourceCwd?: string
  sessionId: string | null
  messageId: string
  answer: string | null
  outcome?: DecisionOutcome | null
}): JSX.Element {
  const tt = useSessionText()
  const answered = answer !== null
  const status = answered ? tt('decisionReplied') : tt('awaitAnswer')
  const { title, rest } = useMemo(() => decisionTitle(question), [question])
  const original = title ? plainTitle(title) : ''
  const translation = useThinkingTranslation(original, useContext(AutoTranslateScope))
  const heading = translation.showing && translation.translated ? translation.translated : original
  const [sending, setSending] = useState(false)
  const suggestionsOn = useStore((s) => s.settings?.promptSuggestions !== false)
  const quick = !answered && !readOnly && !suggestionsOn && !!title && isYesNoQuestion(title)
  const reply = (text: string): void => {
    setSending(true)
    void useStore.getState().send(text, undefined, undefined, undefined, []).then((ok) => { if (!ok) setSending(false) }, () => setSending(false))
  }
  const result = !outcome || outcome.state === 'running' ? '' : outcome.state === 'done' ? outcome.text : tt(OUTCOME_TEXT[outcome.state])
  return (
    <Card as="section" padding="none" receipt={answered} className="v3-decision" data-state={answered ? 'answered' : 'open'} data-arrive={arrive ? '' : undefined} aria-label={heading.replace(/`/g, '') || status} data-testid="v3-decision">
      <CardHead className="v3-decision-head">
        {heading ? <CardStatus tone={answered ? 'muted' : 'ask'} icon={<Icon name={answered ? 'check' : 'message'} size={14} />} className="v3-decision-status" data-testid="v3-decision-status">{status}</CardStatus> : null}
        <CardTitle className="v3-decision-title" data-testid="v3-decision-title">{heading ? <InlineCodeText text={heading} /> : status}</CardTitle>
      </CardHead>
      {rest ? (
        <div className="v3-para v3-decision-body">
          <TranslatedMarkdown text={rest} sourceCwd={sourceCwd} sessionId={sessionId} messageId={`${messageId}:decision`} />
        </div>
      ) : null}
      {quick ? (
        <CardActions className="v3-decision-actions" data-testid="v3-decision-actions">
          <Button variant="secondary" isDisabled={sending} onPress={() => reply(tt('decisionNo'))} data-testid="v3-decision-no">{tt('decisionNo')}</Button>
          <Button variant="primary" isDisabled={sending} onPress={() => reply(tt('decisionYes'))} data-testid="v3-decision-yes">{tt('decisionYes')}</Button>
        </CardActions>
      ) : null}
      {answered && result ? (
        <dl className="v3-decision-trail" data-testid="v3-decision-trail">
          {outcome ? (
            <div className="v3-decision-step" data-kind="outcome" data-state={outcome.state}>
              <dt>{tt('decisionOutcome')}</dt>
              <dd>{result}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}
    </Card>
  )
}

function InlineCodeText({ text }: { text: string }): JSX.Element {
  const runs = useMemo(() => parseUserInline(text), [text])
  return <>{runs.map((run, index) => run.kind === 'code' ? <code key={index} className="v3-wrapup-code">{run.text}</code> : run.text)}</>
}

function plainTitle(title: string): string {
  return title.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/(\*\*|__)(.+?)\1/g, '$2')
}

const NO_PATHS: readonly string[] = []

export function TurnResult({ turn, changes, cwd, readOnly, rewindOwner, text, sourceCwd, arrive = false }: { turn: AssistantTurn; changes: TurnChangeSet | null; cwd?: string; readOnly: boolean; rewindOwner: string | null; text: string; sourceCwd?: string; arrive?: boolean }): JSX.Element {
  const sessionCwd = useStore((s) => s.session?.cwd)
  const changedPaths = useMemo(() => changes?.files.map((file) => file.path) ?? NO_PATHS, [changes])
  const hasTools = turn.tools.length > 0
  const deliverables = useMemo(() => (hasTools ? outcomeFiles(replyFileLinks(text), changedPaths) : []), [hasTools, text, changedPaths])
  return (
    <div className="v3-result" data-testid="v3-turn-result" data-arrive={arrive ? '' : undefined}>
      <TurnChanges turn={turn} changes={changes} deliverables={deliverables} cwd={cwd} previewCwd={sourceCwd || sessionCwd || undefined} readOnly={readOnly} rewindOwner={rewindOwner} />
    </div>
  )
}
