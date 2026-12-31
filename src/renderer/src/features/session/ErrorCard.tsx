import { createContext, useContext, useEffect, useState, type JSX } from 'react'
import { useI18n } from '../../i18n'
import { pushNotice, useStore } from '../../state/store'
import { composerSubmitIdentity, sameComposerView } from '../../state/composer-recovery'
import { loadMessageImages } from '../../state/message-images'
import { refreshLiveQuota, useLiveQuota } from '../../state/live-quota'
import { QuotaResumeNotice } from './QuotaResumeNotice'
import { blockedQuotaWindows, isQuotaWaitError } from '../../../../shared/quota-resume'
import { CONNECT_TIMEOUT_RE, EMPTY_MODEL_ERROR_NOTICE, modelErrorCause, modelErrorResetTime, TRUNCATED_OUTPUT_NOTICE, type ModelErrorCause } from '../../../../shared/model-errors'
import { viewMatchesProjectedSession, sessionViewIdentity } from './view-state'
import { useTurnScope } from './turn-scope'
import { Button } from '../../ui'
import { Card, CardActions, CardBody, CardCode, CardHead, CardStatus, CardSummary, CardTitle } from '../../ui/Card'
import { Icon } from './Icon'
import { useSessionText, type SessionTextKey } from './text'
import { forgetToolExpansion, toolExpansionScopeOf } from './tool-expansion'
import { errorCardModel, errorTitleKey, promptForTurn, type ErrorCardAction } from './turn-lines'
import './error-card.css'

const PRIMARY_ACTIONS: ReadonlySet<ErrorCardAction> = new Set<ErrorCardAction>(['retry', 'wait', 'settings', 'continue', 'modelSettings'])

const RAW_MARK = '原因：'

const CAUSE_HINT: Record<ModelErrorCause, SessionTextKey> = {
  empty: 'errHintEmpty',
  refused: 'errHintRefused',
  quotaRate: 'errHintQuotaRate',
  quotaBalance: 'errHintQuotaBalance',
  quotaUsage: 'errHintQuotaUsage',
  auth: 'errHintAuth',
  authExpired: 'errHintAuthExpired',
  permission: 'errHintPermission',
  region: 'errHintRegion',
  context: 'errHintContext',
  tooLarge: 'errHintTooLarge',
  aborted: 'errHintAborted',
  request: 'errHintRequest',
  notInPlan: 'errHintNotInPlan',
  truncated: 'errHintTruncated',
  restart: 'errHintRestart',
  stream: 'errHintStream',
  serverTimeout: 'errHintServerTimeout',
  timeout: 'errHintTimeout',
  overload: 'errHintOverload',
  unreachable: 'errHintUnreachable',
  hostSave: 'errHintHostSave',
  unknown: 'errHintUnknown'
}

function splitErrorBody(body: string): { explanation: string; raw: string } {
  if (body === EMPTY_MODEL_ERROR_NOTICE || body === TRUNCATED_OUTPUT_NOTICE) return { explanation: body, raw: '' }
  const at = body.lastIndexOf(RAW_MARK)
  if (at < 0) return { explanation: '', raw: body }
  return { explanation: body.slice(0, at).trim(), raw: body.slice(at + RAW_MARK.length).trim() }
}

function isUnknownError(error: string): boolean {
  const raw = splitErrorBody(error.trim()).raw
  return !!raw && modelErrorCause(raw) === 'unknown'
}

export const ErrorCardRetryContext = createContext(true)


const CAUSE_TITLE: Partial<Record<ModelErrorCause, SessionTextKey>> = {
  region: 'errorTitleRegion',
  tooLarge: 'errorTitleTooLarge'
}

const FOLLOW_UP_HINT: Partial<Record<ModelErrorCause, SessionTextKey>> = {
  empty: 'errHintEmptyFollowUp',
  restart: 'errHintRestartFollowUp',
  stream: 'errHintStreamFollowUp'
}

function errorHint(raw: string, tt: (key: SessionTextKey, vars?: Record<string, string | number>) => string, canRetry = true): string {
  const cause = raw ? modelErrorCause(raw) : 'empty'
  if (cause === 'timeout' && CONNECT_TIMEOUT_RE.test(raw)) return tt('errHintConnectTimeout')
  const followUp = canRetry ? undefined : FOLLOW_UP_HINT[cause]
  if (followUp) return tt(followUp)
  const reset = cause === 'quotaUsage' ? modelErrorResetTime(raw) : ''
  return reset ? `${tt(CAUSE_HINT[cause])} · ${tt('errHintQuotaReset', { time: reset })}` : tt(CAUSE_HINT[cause])
}

function isLatestTurn(sourceIds: readonly string[], messages: readonly { id: string; role: string }[]): boolean {
  const lastId = sourceIds.at(-1)
  if (!lastId) return false
  const at = messages.findIndex((message) => message.id === lastId)
  if (at < 0) return false
  for (let i = at + 1; i < messages.length; i += 1) if (messages[i].role === 'user') return false
  return true
}

export function ErrorCard({ sourceIds, error, readOnly = false, recovered = false }: { sourceIds: readonly string[]; error: string; readOnly?: boolean; recovered?: boolean }): JSX.Element | null {
  'use no memo' // 额度自动等待状态按当前时间判断
  const tt = useSessionText()
  const zh = useI18n().lang !== 'en-US'
  const send = useStore((s) => s.send)
  const cycleModel = useStore((s) => s.cycleModel)
  const openSettings = useStore((s) => s.openSettings)
  const compact = useStore((s) => s.compact)
  const scope = useTurnScope()
  const hasPrompt = useStore((s) => promptForTurn(sourceIds, scope ? scope.messages : s.messages) !== null)
  const latest = useStore((s) => isLatestTurn(sourceIds, scope ? scope.messages : s.messages))
  const storeSession = useStore((s) => s.session)
  const session = scope ? scope.session : storeSession
  const running = !!(session?.isAgentRunning || session?.isStreaming || session?.retry)
  const peekedSessionId = useStore((s) => s.peekedSessionId)
  const peekedPath = useStore((s) => s.peekedPath)
  const damagedHeader = useStore((s) => !scope && s.peekNote?.damaged === 'header')
  const armQuotaResume = useStore((s) => s.armQuotaResume)
  const view = scope?.view ?? sessionViewIdentity({ peekedSessionId, peekedPath, session })
  const quotaResume = useStore((s) => (view.sessionId ? s.quotaResume?.[view.sessionId] : undefined))
  const provider = session?.model?.provider
  const liveQuota = useLiveQuota((s) => (provider ? s.entries[provider]?.snapshot : undefined))
  const canRetry = useContext(ErrorCardRetryContext)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [rawToggle, setRawToggle] = useState<boolean | null>(null)
  const rawOpen = rawToggle ?? isUnknownError(error)
  const [copied, setCopied] = useState(false)
  const [arming, setArming] = useState(false)

  const parsed = errorCardModel(error)
  const locked = readOnly || damagedHeader
  const rateLimited = parsed?.kind === 'quota' && parsed.quotaScope === 'rate' && !locked && !recovered
  useEffect(() => {
    if (rateLimited && provider) void refreshLiveQuota(provider, { force: true })
  }, [rateLimited, provider])
  if (!parsed) return null
  if (latest && running) return null
  const windowFull = parsed.kind === 'quota' && parsed.quotaScope === 'rate' && !!liveQuota?.windows?.length && !liveQuota.staleError && blockedQuotaWindows(liveQuota.windows).length > 0
  const model = windowFull ? { ...parsed, quotaScope: 'usage' as const, actions: ['wait', 'model'] as ErrorCardAction[] } : parsed

  const active = !scope && viewMatchesProjectedSession(view, session)
  const waitable = parsed.kind === 'quota' && isQuotaWaitError(model.body) && active && latest && !locked && !recovered
  // 预览态尚未激活 runner 时 session 为空，但当前视图已有 view.sessionId，仍需展示并允许操作等待卡片
  if (!scope && latest && !locked && !recovered && quotaResume) return <QuotaResumeNotice sessionId={view.sessionId} />
  const withWait: ErrorCardAction[] = waitable && model.quotaScope === 'usage' && !model.actions.includes('wait') ? [...model.actions, 'wait'] : model.actions
  const actions = active && latest && !locked && !recovered
    ? withWait.filter((action) => action !== 'retry' || hasPrompt)
    : []


  const run = (action: ErrorCardAction): void => {
    if (action === 'retry') {
      const before = useStore.getState()
      const prompt = promptForTurn(sourceIds, before.messages)
      if (!prompt) return
      const target = composerSubmitIdentity(before)
      const beforeView = sessionViewIdentity({
        peekedSessionId: before.peekedSessionId,
        peekedPath: before.peekedPath,
        session: before.session
      })
      void loadMessageImages(prompt.images).then((loaded) => {
        const after = useStore.getState()
        const afterView = sessionViewIdentity({
          peekedSessionId: after.peekedSessionId,
          peekedPath: after.peekedPath,
          session: after.session
        })
        const afterTarget = composerSubmitIdentity(after)
        const afterRunning = !!(after.session?.isAgentRunning || after.session?.isStreaming || after.session?.retry)
        // 读图期间会话、运行代次或最新轮次任一变化时中止，避免旧内容误发到新目标
        const stillSameTarget =
          sameComposerView(after, target) &&
          afterView.key === beforeView.key &&
          afterView.sessionId === beforeView.sessionId &&
          viewMatchesProjectedSession(afterView, after.session) &&
          afterTarget.runId === target.runId &&
          afterTarget.generation === target.generation &&
          afterTarget.taskId === target.taskId &&
          !afterRunning &&
          isLatestTurn(sourceIds, after.messages) &&
          promptForTurn(sourceIds, after.messages) !== null
        if (!stillSameTarget) return
        const images = loaded.every((image) => image !== null) ? loaded : null
        if (!images) {
          useStore.setState((s) => ({ notices: pushNotice(s.notices, 'error', zh ? '原图读取失败，已取消重试' : 'Could not read the original images; retry cancelled') }))
          return
        }
        forgetToolExpansion(toolExpansionScopeOf(beforeView.sessionId, beforeView.sessionFile))
        return send(prompt.text, images.length ? images : undefined, undefined, undefined, [])
      })
      return
    }
    if (action === 'model') {
      void cycleModel()
      return
    }
    if (action === 'settings') {
      openSettings('models')
      return
    }
    if (action === 'continue') {
      void send(tt('errorContinueMessage'), undefined, undefined, undefined, [])
      return
    }
    if (action === 'modelSettings') {
      openSettings('models')
      return
    }
    if (action === 'wait') {
      if (arming) return
      setArming(true)
      void armQuotaResume().finally(() => setArming(false))
      return
    }
    void compact()
  }

  const copy = (): void => {
    void navigator.clipboard.writeText(model.body).then(
      () => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 2000)
      },
      () => undefined
    )
  }

  const LABEL: Record<ErrorCardAction, string> = {
    retry: tt('errorRetry'),
    model: tt('errorModel'),
    compact: tt('errorCompact'),
    wait: tt('errorWaitQuota'),
    settings: tt('errorSettings'),
    continue: tt('errorContinue'),
    modelSettings: tt('errorModelSettings')
  }

  const bodyParts = splitErrorBody(model.body)
  const titleKey = bodyParts.raw ? CAUSE_TITLE[modelErrorCause(bodyParts.raw)] : undefined
  const title = tt(titleKey ?? errorTitleKey(model))
  const hint = windowFull ? tt('errorQuotaWindowFull') : model.kind === 'truncated' ? tt(CAUSE_HINT.truncated) : errorHint(bodyParts.raw, tt, canRetry)
  const hintTip = zh && bodyParts.explanation ? bodyParts.explanation : undefined
  const explanation = <p className="v3-errorcard-body" data-testid="v3-error-explanation" title={hintTip}>{hint}</p>
  const rawBlock = bodyParts.raw ? <CardCode tone="fail" className="v3-errorcard-raw" data-testid="v3-error-raw">{bodyParts.raw}</CardCode> : null
  const copyButton = (
    <>
      <Button
        size="sm"
        variant="ghost"
        className="v3-errorcard-tool"
        icon={<Icon name={copied ? 'check' : 'copy'} size={14} />}
        data-testid="v3-error-copy"
        onPress={copy}
      >
        {copied ? tt('msgCopied') : tt('errCopyDetails')}
      </Button>
      <span className="v3-errorcard-status" role="status" aria-live="polite">
        {copied ? tt('msgCopied') : ''}
      </span>
    </>
  )

  const stopped = model.kind === 'aborted' && !recovered
  if (recovered || stopped) {
    return (
      <Card receipt padding="none" className="v3-errorcard" role="status" data-testid="v3-error-card" data-kind={model.kind} data-recovered={recovered || undefined} data-stopped={stopped || undefined}>
        <CardSummary expanded={detailsOpen} onPress={() => setDetailsOpen((open) => !open)} title={tt('errViewDetails')} data-testid="v3-error-toggle">
          <CardStatus tone="muted" icon={<Icon name={stopped ? 'stop' : 'refresh'} size={13} />}>{stopped ? tt('errStoppedStatus') : tt('errRecoveredStatus')}</CardStatus>
          {stopped ? null : <CardTitle clamp className="v3-errorcard-title" data-testid="v3-error-title">{title}</CardTitle>}
          {detailsOpen ? null : <span className="v3-errorcard-preview">{hint}</span>}
        </CardSummary>
        {detailsOpen ? (
          <CardBody className="v3-errorcard-details" data-testid="v3-error-body">
            {explanation}
            {rawBlock}
            <div className="v3-errorcard-tools">{copyButton}</div>
          </CardBody>
        ) : null}
      </Card>
    )
  }

  const ordered = [...actions.filter((action) => !PRIMARY_ACTIONS.has(action)), ...actions.filter((action) => PRIMARY_ACTIONS.has(action))]
  const tools = (
    <div className="v3-errorcard-tools">
      {bodyParts.raw ? (
        <Button
          size="sm"
          variant="ghost"
          className="v3-errorcard-tool"
          icon={<Icon name={rawOpen ? 'chevron-up' : 'chevron-down'} size={14} />}
          aria-expanded={rawOpen}
          data-testid="v3-error-raw-toggle"
          onPress={() => setRawToggle(!rawOpen)}
        >
          {rawOpen ? tt('errRawHide') : tt('errRaw')}
        </Button>
      ) : null}
      {copyButton}
    </div>
  )
  return (
    <Card tone="fail" padding="md" className="v3-errorcard" role="alert" data-testid="v3-error-card" data-kind={model.kind}>
      <CardHead>
        <CardStatus tone="fail" icon={<Icon name="warn" size={14} />}>{tt('errStatus')}</CardStatus>
        <CardTitle data-testid="v3-error-title">{title}</CardTitle>
      </CardHead>
      <CardBody className="v3-errorcard-details" data-testid="v3-error-body">
        {explanation}
        {rawOpen ? rawBlock : null}
      </CardBody>
      <CardActions className="v3-errorcard-actions" lead={tools}>
        {ordered.map((action) => (
          <Button
            key={action}
            variant={PRIMARY_ACTIONS.has(action) ? 'primary' : 'ghost'}
            data-testid={`v3-error-${action}`}
            isDisabled={action === 'wait' && arming}
            onPress={() => run(action)}
          >
            {LABEL[action]}
          </Button>
        ))}
      </CardActions>
    </Card>
  )
}
