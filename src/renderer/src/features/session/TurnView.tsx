import { hourCycleOption, timeFormatPreference } from '../../lib/time-format'
import { memo, useContext, useEffect, useMemo, useState, useSyncExternalStore, type JSX, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { currentLang, useI18n, useT } from '../../i18n'
import { useStore } from '../../state/store'
import { useSessionText } from './text'
import { TranslatedMarkdown } from './TranslatedMarkdown'
import { AutoTranslateScope, useSessionTranslate } from './session-translate'
import { useAppearDelay } from './reply-appear'
import { TurnArtifacts } from './MessageParts'
import { SuggestedTaskCards } from './SuggestedTaskCard'
import { MemorySavedLines } from './MemorySavedLines'
import { StreamPlanCard } from './StreamPlanCard'
import { ThinkingAside, ThinkingLine } from './Thinking'
import { ToolSteps } from './ToolSteps'
import { TurnFold, TurnProcess, hasFoldableWork } from './TurnProcess'
import { TurnOperationFailure, TurnOperationTimeline } from './TurnOperations'
import { conciseSegment, inlineProcessArtifactIds, processFailuresAlert, processSummary, splitAtCompaction, splitTurnProcess, spreadEndsInGroup, withGeminiProgressNotes, withoutThinking } from './turn-process'
import { liveToolGlowId } from './tool-run-model'
import { showsThinkingAside, showsThinkingInline } from './transcript-view-model'
import { ToolExpansionScope, TranscriptViewScope, useAsideFit, useToolExpansion } from './use-tool-run'
import { toolExpansion } from './tool-expansion'
import { PROMPT_SUGGESTION_STATUS_KEY, replyPair } from '../composer/prompt-suggestion'
import { useTranscriptView } from '../../state/transcript-view'
import { approvalCallIds } from './tool-run-model'
import { MessageImage } from './Image'
import { activateForRewind, needsActivation } from './rewind-actions'
import { UserText } from './UserText'
import { MessageFiles } from './MessageFiles'
import { splitFileReferences } from '../composer/file-refs'
import { Icon } from './Icon'
import { Badge, IconButton, Notice } from '../../ui'
import { motionAllowed, useArrival } from '../../ui/motion-hooks'
import { imageRefLabel, imageRefPrefix, referencedImageNumbers, stripImageLegend, usedImageRefPrefix } from '../composer/image-refs'
import { formatDuration } from '../../../../shared/duration'
import { matchCheckpoint, type CheckpointRecord } from '../../../../shared/checkpoints'
import { ANTIGRAVITY_PROVIDER } from '../../../../shared/antigravity'
import { StreamNotice } from '../../ui/StreamNotice'
import { AgentOrigin, SessionMessageBlock } from './SessionMessageTurn'
import { findTurnModel, turnModelLabel } from './turn-model-label'
import { useSubagentModelName } from './subagent-model-name'
import { ErrorCard } from './ErrorCard'
import { LiveRunNotice } from './RunNotice'
import { QuotaResumeNotice } from './QuotaResumeNotice'
import { SessionTimerRows } from './SessionTimerRows'
import { CompactCommandEcho, CompactionMarker } from './CompactionMarker'
import { BranchSummary } from './BranchSummary'
import { SubagentLine } from './SubagentLine'
import { WorkflowCards } from './WorkflowCard'
import type { TurnSubagentScope } from '../../state/subagent-view'
import { WebSearchTurnProvider } from './web-search/citations'
import { ReplySources } from './web-search/ReplySources'
import { compactionAnchorId, viewEdge } from './turn-lines'
import { BranchPager, type BranchPagerBinding } from './BranchPager'
import { useTurnScope } from './turn-scope'
import type { AssistantTurn, BashTurn, HostTurn, NoteTurn, Turn, TurnSegment, UserTurn } from '../../../../shared/turns'
import { withoutWrapUp } from './wrap-up'
import { stripImageNotice } from './effective-messages'
import { DecisionBlock, TurnResult } from './TurnOutcome'
import { joinedRunSettled, runMessagesFrom, turnChangeSet, turnRunPlace, turnSpanMs } from './turn-process'
import { groupIntoTurns } from '../../../../shared/turns'
import type { UIMessage } from '../../../../shared/ipc'
import { splitDecision, type DecisionOutcome } from './turn-outcome'
import { ToolLocateScope, type ToolLocateTarget } from './use-tool-run'

const COMPACTION_AT_END = '\u0000end'
const NO_RUN_MESSAGES: UIMessage[] = []

const REPLY_APPEAR_MS = 160

export const TurnView = memo(function TurnView({ turn, streaming, readOnly = false, sessionId = null, rewindOwner = null, branchPager, subagentScope, tail, answer, outcome = null, toolTarget = null }: { turn: Turn; toolTarget?: ToolLocateTarget | null; streaming?: boolean; readOnly?: boolean; sessionId?: string | null; rewindOwner?: string | null; branchPager?: BranchPagerBinding; subagentScope?: TurnSubagentScope; tail?: boolean; answer?: string | null; outcome?: DecisionOutcome | null }): JSX.Element | null {
  const translate = useSessionTranslate((s) => !!sessionId && !!s.sessions[sessionId])
  if (turn.kind === 'user') return <UserTurnView turn={turn} readOnly={readOnly || turn.msg.id.startsWith('submitting-')} rewindOwner={rewindOwner} branchPager={branchPager} />
  if (turn.kind === 'host') return <HostTurnView turn={turn} />
  if (turn.kind === 'bash') return <BashTurnView turn={turn} />
  if (turn.kind === 'note') return <AutoTranslateScope.Provider value={translate}><NoteTurnView turn={turn} sessionId={sessionId} /></AutoTranslateScope.Provider>
  return <AutoTranslateScope.Provider value={translate}><ToolLocateScope.Provider value={toolTarget}><AssistantTurnView turn={turn} streaming={streaming} readOnly={readOnly} sessionId={sessionId} rewindOwner={rewindOwner} subagentScope={subagentScope} tail={tail} answer={answer} outcome={outcome} /></ToolLocateScope.Provider></AutoTranslateScope.Provider>
})

// 消息上的图标按钮：悬停稍久才出提示，放在按钮下方，免得扫读消息时被挡住
const MESSAGE_TOOLTIP_DELAY_MS = 800

function MessageIconButton({ label, className = 'v3-msg-btn', children, ...props }: { label: string; className?: string; children: ReactNode; onPress: () => void; isDisabled?: boolean; 'data-testid'?: string }): JSX.Element {
  return (
    <IconButton {...props} className={className} size="sm" aria-label={label} tooltip={label} tooltipDelay={MESSAGE_TOOLTIP_DELAY_MS} tooltipPlacement="bottom">
      {children}
    </IconButton>
  )
}

const FRESH_USER_MS = 1500
const freshUserStamps = new Set<number>()

function claimFreshUser(timestamp: number | undefined): boolean {
  if (!timestamp || freshUserStamps.has(timestamp) || Date.now() - timestamp > FRESH_USER_MS || !motionAllowed()) return false
  freshUserStamps.add(timestamp)
  if (freshUserStamps.size > 64) freshUserStamps.delete(freshUserStamps.values().next().value as number)
  return true
}

function ownedCheckpointId(records: readonly CheckpointRecord[], msg: UIMessage, owner: string | null): string | null {
  if (!msg.text || !owner) return null
  return matchCheckpoint(records.filter((record) => record.sessionKey === owner), msg.text, msg.timestamp)?.id ?? null
}

function UserTurnView({ turn, readOnly, rewindOwner, branchPager }: { turn: UserTurn; readOnly: boolean; rewindOwner: string | null; branchPager?: BranchPagerBinding }): JSX.Element | null {
  const t = useT()
  const { lang } = useI18n()
  const msg = turn.msg
  const [fresh] = useState(() => claimFreshUser(msg.timestamp))
  const checkpoints = useStore((s) => s.checkpoints)
  const checkpointId = useMemo(() => (readOnly ? null : ownedCheckpointId(checkpoints, msg, rewindOwner)), [checkpoints, msg, readOnly, rewindOwner])
  const [opening, setOpening] = useState(false)
  const openRewind = useStore((s) => s.openRewind)
  const tt = useSessionText()
  const [copyState, setCopyState] = useCopyState()
  const pagerModel = msg.entryId ? branchPager?.models.get(msg.entryId) ?? null : null
  const fileContent = splitFileReferences(stripImageLegend(stripImageNotice(msg.text ?? '')))
  const displayText = fileContent.text
  const refPrefix = usedImageRefPrefix(displayText) ?? imageRefPrefix(lang)
  const showImageRefs = (msg.images?.length ?? 0) > 1 || referencedImageNumbers(displayText).length > 0
  const imageItems = msg.images?.map((image, i) => {
    const src = image.data ? `data:${image.mimeType};base64,${image.data}` : image.url
    return src ? { src, alt: imageRefLabel(refPrefix, i + 1) } : null
  }) ?? []
  const imageGallery = imageItems.filter((image) => image !== null)
  const openHere = async (): Promise<void> => {
    let recordId = checkpointId
    if (needsActivation(rewindOwner)) {
      setOpening(true)
      const owner = await activateForRewind().finally(() => setOpening(false))
      if (!owner) return
      recordId = ownedCheckpointId(useStore.getState().checkpoints, msg, owner)
    }
    openRewind({ recordId, entryId: msg.entryId ?? null, preview: msg.text ?? '', composerText: displayText, composerImages: msg.images })
  }
  const copyMessage = async (): Promise<void> => {
    if (!msg.images?.length) return navigator.clipboard.writeText(displayText)
    const result = await window.yan.attachments.copyMessage(displayText, msg.images ?? [])
    if (!result.ok) throw new Error(result.error)
  }
  return (
    <article className="v3-msg user" data-msg-id={msg.id} data-turn-id={turn.id} data-fresh={fresh ? '' : undefined}>
      <div className="v3-user-body">
        {msg.agent ? <AgentOrigin agent={msg.agent} /> : null}
        {msg.question ? (
          <Badge data-testid="v3-question-tag">
            <Icon name="message" size={12} />
            {t('chat.questionTag')}
          </Badge>
        ) : null}

        {msg.images?.length ? (
          <div className="v3-user-images">
            {imageItems.map((image, i) => (
              <div key={i} className="v3-user-image">
                {image ? <MessageImage {...image} gallery={imageGallery} className="v3-img-thumb" /> :
                  <div className="v3-img-missing"><Icon name="image" size={12} /><span>{t('chat.imageMissing')}</span></div>}
                {showImageRefs ? <Badge tone="accent" className="v3-user-image-ref">{imageRefLabel(refPrefix, i + 1)}</Badge> : null}
              </div>
            ))}
          </div>
        ) : null}

        {fileContent.files.length ? <MessageFiles files={fileContent.files} sourceCwd={msg.sourceCwd} /> : null}

        {msg.qa?.length ? (
          <div className="v3-qa" data-testid="v3-question-qa">
            {msg.qa.map((item, i) => (
              <div key={i} className="v3-qa-item">
                <div className="v3-qa-q">{item.question}</div>
                {item.answer ? <div className="v3-qa-a">{item.answer}</div> : null}
              </div>
            ))}
          </div>
        ) : displayText ? (
          <div className="v3-bubble">
            <UserText text={displayText} />
          </div>
        ) : null}

        <div className="v3-msg-meta v3-user-actions" role="toolbar" aria-label={tt('msgActions')} data-testid="v3-user-actions">
          {pagerModel && branchPager ? (
            <BranchPager
              model={pagerModel}
              disabled={branchPager.disabled}
              pending={branchPager.pending !== null}
              error={branchPager.error}
              onNavigate={branchPager.onNavigate}
            />
          ) : null}
          {displayText || imageGallery.length ? (
            <MessageIconButton
              label={copyState === 'copied' ? tt('msgCopied') : copyState === 'failed' ? tt('msgCopyFailed') : tt('msgCopy')}
              data-testid="v3-msg-copy"
              onPress={() => void copyMessage().then(() => setCopyState('copied'), () => setCopyState('failed'))}
            >
              <Icon name={copyState === 'copied' ? 'check' : 'copy'} size={14} />
            </MessageIconButton>
          ) : null}
          {/* 编辑、回退代码、分支合成一个「回到这里」，在弹窗里选对话和文件怎么回 */}
          {!readOnly && (checkpointId || msg.entryId) ? (
            <MessageIconButton
              label={t('chat.rewind')}
              data-testid="v3-msg-rewind"
              isDisabled={opening}
              onPress={() => void openHere()}
            >
              <Icon name="back" size={14} />
            </MessageIconButton>
          ) : null}
          {msg.id.startsWith('submitting-') ? <span role="status">{t('composer.sending')}</span> : msg.timestamp ? <TurnClock timestamp={msg.timestamp} /> : null}
        </div>
      </div>
    </article>
  )
}

function HostTurnView({ turn }: { turn: HostTurn }): JSX.Element {
  const t = useT()
  const { msg, notice } = turn
  if (notice.kind === 'session-message') {
    return (
      <article className="v3-msg host" data-msg-id={msg.id} data-turn-id={turn.id}>
        <SessionMessageBlock message={notice.message} meta={msg.timestamp ? <TurnClock timestamp={msg.timestamp} /> : null} />
      </article>
    )
  }
  const label = notice.kind === 'session-moved' ? t('chat.hostMoved', { path: notice.cwd })
    : notice.kind === 'quota-resume' ? t('chat.hostQuota')
    : notice.kind === 'timer' ? t('chat.hostTimer', { note: notice.notes.join(' · ') })
    : notice.kind === 'interrupted-resume' ? t('chat.hostInterrupted')
    : notice.kind === 'account-switch' ? t('chat.hostAccountSwitch')
    : notice.kind === 'terminal' ? t(`chat.hostTerminal.${notice.state}`, { command: notice.command })
    : notice.kind === 'wrap-up' ? t('chat.hostWrapUp')
    : notice.kind === 'generic' ? notice.title
    : notice.reason === 'loop' ? t('chat.hostLoop')
    : notice.reason === 'key-failover' ? t('chat.hostKeyFailover') : t('chat.hostModelError')
  return (
    <article className="v3-msg host" data-msg-id={msg.id} data-turn-id={turn.id}>
      <StreamNotice
        icon={<Icon name={notice.kind === 'session-moved' ? 'folder' : notice.kind === 'terminal' ? 'terminal' : notice.kind === 'timer' ? 'clock' : 'refresh'} size={14} />}
        title={msg.text}
        meta={msg.timestamp ? <TurnClock timestamp={msg.timestamp} /> : null}
        testId="v3-host-notice"
      >
        {label}
      </StreamNotice>
    </article>
  )
}

function BashTurnView({ turn }: { turn: BashTurn }): JSX.Element {
  const t = useT()
  const msg = turn.msg
  return (
    <article className="v3-msg bash" data-msg-id={msg.id} data-turn-id={turn.id}>
      <Badge>{t('chat.bash')}</Badge>
      <ToolSteps tools={msg.toolCalls ?? []} />
      {msg.error ? <Notice tone="fail" compact>{msg.error}</Notice> : null}
    </article>
  )
}

function NoteTurnView({ turn, sessionId }: { turn: NoteTurn; sessionId: string | null }): JSX.Element {
  const t = useT()
  const msg = turn.msg
  const summary = msg.note?.kind === 'branchSummary'
  const label = summary ? t('chat.noteBranchSummary')
    : msg.note?.customType ? `${t('chat.noteCustom')} · ${msg.note.customType}` : t('chat.noteCustom')
  const head = (
    <>
      <Icon name={summary ? 'branch' : 'message'} size={13} />
      <span className="v3-note-label">{label}</span>
      {msg.timestamp ? <TurnClock timestamp={msg.timestamp} /> : null}
      {summary ? <Icon name="chevron-right" size={13} className="v3-note-chev" /> : null}
    </>
  )
  const body = (
    <div className="v3-note-body">
      {msg.text ? <div className="v3-para"><TranslatedMarkdown text={msg.text} sessionId={sessionId} messageId={msg.id} /></div> : null}
      {msg.images?.length ? (
        <div className="v3-note-images">
          {msg.images.map((im, i) =>
            im.data ? <MessageImage key={i} src={`data:${im.mimeType};base64,${im.data}`} className="v3-img-thumb" /> :
            im.url ? <MessageImage key={i} src={im.url} className="v3-img-thumb" /> : null
          )}
        </div>
      ) : null}
    </div>
  )
  return (
    <article className="v3-msg note" data-msg-id={msg.id} data-turn-id={turn.id} data-note={msg.note?.kind ?? 'custom'} data-testid="v3-note">
      {summary ? (
        <details className="v3-note">
          <summary className="v3-note-head">{head}</summary>
          {body}
        </details>
      ) : (
        <div className="v3-note">
          <div className="v3-note-head">{head}</div>
          {body}
        </div>
      )}
    </article>
  )
}

function replyText(turn: AssistantTurn): string {
  const text = (turn.segments.length
    ? turn.segments.flatMap((segment) => segment.response ? [segment.response.text] : [])
    : [turn.response?.text ?? '']).join('\n\n').trim()
  return text
}

function AssistantTurnView({ turn: rawTurn, streaming, readOnly, sessionId, rewindOwner, subagentScope, tail, answer, outcome }: { turn: AssistantTurn; streaming?: boolean; readOnly: boolean; sessionId: string | null; rewindOwner: string | null; subagentScope?: TurnSubagentScope; tail?: boolean; answer?: string | null; outcome: DecisionOutcome | null }): JSX.Element | null {
  const sourceTurn = useMemo(() => withoutWrapUp(rawTurn), [rawTurn])
  const view = useTranscriptView(sessionId)
  const inline = showsThinkingInline(view)
  const aside = showsThinkingAside(view)
  const strip = inline ? keepSegment : aside ? withoutThinking : conciseSegment
  const turn = inline ? sourceTurn : { ...sourceTurn, segments: sourceTurn.segments.map(strip) }
  const turnThinking = aside || (!inline && !turn.thinkingLive) ? '' : turn.thinking ?? ''
  const asideThinking = aside ? sourceTurn.thinking ?? '' : ''
  const asideFits = useAsideFit()
  const arrived = useArrival(!!streaming)
  const scope = useTurnScope()
  const focusedCwd = useStore((s) => s.session?.cwd)
  const sessionCwd = scope ? scope.cwd ?? scope.session?.cwd : focusedCwd
  const changeCwd = sourceTurn.response?.sourceCwd || sessionCwd || undefined
  const scopedMessages = scope?.messages ?? null
  const thinkingStartedAt = useStore((s) => sourceTurn.thinkingLive ? (scopedMessages ?? s.messages).findLast((message) => sourceTurn.sourceIds.includes(message.id) && message.thinkingLive)?.thinkingStartedAt : undefined)
  const runPlace = useStore(useShallow((s) => turnRunPlace(scopedMessages ?? s.messages, sourceTurn.sourceIds)))
  const runMessages = useStore(useShallow((s) => runMessagesFrom(scopedMessages ?? s.messages, runPlace.runFirstId, sourceTurn.sourceIds) ?? NO_RUN_MESSAGES))
  const runTurn = useMemo(() => {
    if (!runMessages.length) return sourceTurn
    const merged = groupIntoTurns(runMessages).find((item): item is AssistantTurn => item.kind === 'assistant')
    return merged ? withoutWrapUp(merged) : sourceTurn
  }, [runMessages, sourceTurn])
  const runEnded = !streaming && !runPlace.continues
  // 运行中用户已打开某条工具详情时，结束后不再收起，免得正在看的内容被收走、过程树重挂。
  const expansionScope = useContext(ToolExpansionScope)
  const [keepUnfolded, setKeepUnfolded] = useToolExpansion(`unfold:${turn.id}`)
  const openedLive = useSyncExternalStore(toolExpansion.subscribe, () => !!streaming && turn.tools.some((call) => toolExpansion.get(expansionScope, `step:${call.id}`) === true))
  useEffect(() => {
    if (openedLive && !keepUnfolded) setKeepUnfolded(true)
  }, [openedLive, keepUnfolded, setKeepUnfolded])
  const runSettled = useStore((s) => !streaming && runPlace.continues && joinedRunSettled(scopedMessages ?? s.messages, sourceTurn.sourceIds))
  const changes = useMemo(() => (runEnded ? turnChangeSet(runTurn, changeCwd) : null), [runEnded, runTurn, changeCwd])
  const edge = useStore(useShallow((s) => viewEdge(turn.sourceIds, scopedMessages ?? s.messages, !!streaming)))
  const spanMs = useStore((s) => {
    if (streaming || sourceTurn.elapsedMs !== undefined) return undefined
    return turnSpanMs(scopedMessages ?? s.messages, runTurn.sourceIds, runTurn.tools)
  })
  const compactionSpot = useStore((s) => {
    const session = scope ? scope.session : s.session
    if (session?.compaction) return edge.last ? COMPACTION_AT_END : null
    if (!session?.lastCompaction) return null
    const anchor = compactionAnchorId(scopedMessages ?? s.messages, session.lastCompaction)
    if (anchor === null || !turn.sourceIds.includes(anchor)) return null
    return anchor === turn.sourceIds.at(-1) ? COMPACTION_AT_END : anchor
  })
  const compactionToolId = useStore((s) => compactionSpot === null || compactionSpot === COMPACTION_AT_END ? null : (scopedMessages ?? s.messages).find((message) => message.id === compactionSpot)?.toolCalls?.at(-1)?.id ?? null)
  const approvals = useStore((s) => streaming ? s.approvals : undefined)
  const choiceStatus = useStore(s => tail && !readOnly && !streaming && s.settings?.promptSuggestions !== false && !s.peekedSessionId && !s.approvals.length && !s.approvalReviews.length && !s.uiRequests.length ? s.statuses[PROMPT_SUGGESTION_STATUS_KEY] : undefined)
  const approvalIds = approvals ? approvalCallIds(approvals, turn.tools, sessionId) : undefined
  const promoted = turn.response?.hasTools ? (turn.responseParts?.length ? turn.responseParts : [turn.response]) : []
  const commentary = promoted.length ? [...turn.commentary, ...promoted] : turn.commentary
  const hasImageProgress = turn.imageProgress.some((item) => item.stage !== 'done')
  const replyReady = useAppearDelay(sourceTurn.segments.filter((segment) => segment.response).map((segment) => segment.id), !!streaming && (turn.tools.length > 0 || !!turn.thinking), REPLY_APPEAR_MS)
  const beforeReply = !!streaming && !turn.response?.text && !commentary.length && !turn.tools.length && !turn.artifacts.length && !hasImageProgress
  const preReply = beforeReply ? sourceTurn.thinkingLive ? 'thinking' : !turn.thinking ? 'waiting' : undefined : undefined
  const hasBody = commentary.length > 0 || !!turn.response || turn.tools.length > 0 || !!turn.thinking || turn.artifacts.length > 0 || hasImageProgress || !!turn.error || !!turn.terminalReason
  if (!hasBody && !streaming) return null
  const flow = flowSegments(sourceTurn, commentary)
  const split = flow ? splitTurnProcess(flow, { keepThinking: !aside }) : null
  const processSegs = split ? (inline ? split.process : withGeminiProgressNotes(split.process, sourceTurn.model)) : []
  const compactionCut = compactionSpot !== null && compactionSpot !== COMPACTION_AT_END ? { messageId: compactionSpot, toolId: compactionToolId } : null
  const compactionInProcess = compactionCut && splitAtCompaction(processSegs, compactionCut) ? compactionCut : null
  const showCompaction = compactionSpot !== null && !compactionInProcess
  const failuresAlert = processFailuresAlert(sourceTurn, !!streaming)
  // 结束且顺利的回合把进度说明、工具组与思考收成一行；出错、停止或没有最终回复时保持展开，方便看清经过。
  // 被后台通知切开的前几段没有自己的最终回复，等整段 run 结束后也各自收起。
  const folded = (runEnded ? !!split?.reply : runSettled) && !keepUnfolded && !inline && !split?.tail.length && !failuresAlert && hasFoldableWork(processSegs)
  const turnElapsedMs = sourceTurn.elapsedMs ?? spanMs
  const withChoices = !!replyPair(choiceStatus, split?.reply?.response?.text ?? turn.response?.text)
  const decision = !withChoices && !streaming && answer !== undefined && split?.reply && !split.tail.length &&
    !sourceTurn.model?.startsWith('antigravity/') ? splitDecision(split.reply.response?.text ?? '') : null
  const tailSegments = split ? split.tail.map(strip) : []
  const inlineArtifactIds = processSegs.length && !folded ? inlineProcessArtifactIds(processSegs, { foldThinking: view !== 'thinking', hasTail: tailSegments.length > 0 }) : null
  const remainingArtifacts = inlineArtifactIds?.size ? turn.artifacts.filter((artifact) => !inlineArtifactIds.has(artifact.id)) : turn.artifacts
  const thinkingNote = tail && !streaming && (inline || aside) && !sourceTurn.thinking && (!!turn.response || turn.tools.length > 0)
  const thinkingBySegment = processSegs.length > 0
  const glowId = liveToolGlowId(turn.tools)
  const lastSource = turn.sourceIds.at(-1)
  const liveText = (id: string | undefined): boolean => !!streaming && !!id && id.startsWith(`${lastSource}#`)
  const errorCard = turn.error ? <ErrorCard sourceIds={turn.sourceIds} error={turn.error} readOnly={readOnly} recovered={!!turn.errorRecovered} /> : null

  return (
    <TranscriptViewScope.Provider value={view}>
      <article className={`v3-msg assistant ${streaming ? 'streaming' : ''}`} data-turn-id={turn.id} data-tail={tail ? '' : undefined} data-choice-source={withChoices ? '' : undefined} data-tools={turn.tools.length} data-transcript-view={view} data-aside={asideThinking ? '' : undefined} data-aside-fit={asideThinking && asideFits ? '' : undefined}>
        {asideThinking ? <ThinkingAside text={asideThinking} ms={sourceTurn.thinkingMs} live={sourceTurn.thinkingLive} stacked={!asideFits} /> : null}
        <WebSearchTurnProvider tools={turn.tools}>
        <div className="v3-assistant-body">
          {edge.first ? <BranchSummary /> : null}
          {thinkingNote ? <ThinkingAvailability empty={!!sourceTurn.thinkingEmpty} model={sourceTurn.model} /> : null}
          {thinkingBySegment ? null : <ThinkingLine text={turnThinking} ms={turn.thinkingMs} live={turn.thinkingLive} startedAt={thinkingStartedAt} />}
  
          {split ? (
            <>
              {split.leadReplies.filter((segment) => replyReady(segment.id)).map((segment) => (
                <div key={segment.id} className="v3-seg" data-testid="v3-seg">
                  <div className="v3-para" data-citation-reply>
                    <TranslatedMarkdown text={segment.response?.text ?? ''} sourceCwd={segment.response?.sourceCwd} sessionId={sessionId} messageId={segment.response?.id ?? segment.id} />
                  </div>
                </div>
              ))}
              {processSegs.length ? (() => {
                const process = (
                  <TurnProcess
                    process={processSegs}
                    live={!!streaming}
                    openByDefault={!split.reply && !split.tail.length && !!tail}
                    alertFailures={failuresAlert}
                    showFailures={!runPlace.continues}
                    view={view}
                    sessionId={sessionId}
                    turnId={turn.id}
                    approvalIds={approvalIds}
                    glowId={glowId}
                    compactionAfter={compactionInProcess}
                    hasTail={tailSegments.length > 0}
                  />
                )
                return folded ? <TurnFold turnId={turn.id} segments={processSegs} elapsedMs={runEnded ? turnElapsedMs : undefined}>{process}</TurnFold> : process
              })() : null}
              {split.earlierReplies.filter((segment) => replyReady(segment.id)).map((segment) => (
                <div key={segment.id} className="v3-seg" data-testid="v3-seg">
                  <div className="v3-para" data-citation-reply>
                    <TranslatedMarkdown text={segment.response?.text ?? ''} sourceCwd={segment.response?.sourceCwd} sessionId={sessionId} messageId={segment.response?.id ?? segment.id} />
                  </div>
                </div>
              ))}
              {split.reply && replyReady(split.reply.id) ? (
                <div className="v3-seg" data-testid="v3-seg">
                  {decision?.body !== '' ? (
                    <div className="v3-para" data-citation-reply>
                      <TranslatedMarkdown text={decision ? decision.body : split.reply.response?.text ?? ''} sourceCwd={split.reply.response?.sourceCwd} live={liveText(split.reply.response?.id)} sessionId={sessionId} messageId={split.reply.response?.id ?? split.reply.id} />
                    </div>
                  ) : null}
                </div>
              ) : null}
              {tailSegments.map((seg, si) => {
                const last = si === tailSegments.length - 1
                return (
                  <div key={seg.id} className="v3-seg" data-testid="v3-seg">
                    {thinkingBySegment ? <ThinkingLine text={seg.thinking} ms={seg.thinkingMs} live={seg.thinkingLive} startedAt={thinkingStartedAt} /> : null}
                    {seg.commentary.length ? (
                      <div className="v3-commentary">
                        {seg.commentary.map((part, i) => (
                          <div key={part.id} className="v3-para dim">
                            <TranslatedMarkdown text={part.text} sourceCwd={part.sourceCwd} live={!!streaming && last && !seg.response && i === seg.commentary.length - 1} sessionId={sessionId} messageId={part.id} />
                          </div>
                        ))}
                      </div>
                    ) : null}
                    <ToolSteps tools={seg.tools} approvalIds={approvalIds} glowId={glowId} />
                    {seg.response && replyReady(seg.id) ? (
                      <div className="v3-para" data-citation-reply>
                        <TranslatedMarkdown text={seg.response.text} sourceCwd={seg.response.sourceCwd} live={liveText(seg.response.id)} sessionId={sessionId} messageId={seg.response.id} />
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </>
          ) : (
            <>
              {commentary.length ? (
                <div className="v3-commentary">
                  {commentary.map((part, i) => (
                    <div key={part.id} className="v3-para dim">
                      <TranslatedMarkdown text={part.text} sourceCwd={part.sourceCwd} live={!!streaming && i === commentary.length - 1} sessionId={sessionId} messageId={part.id} />
                    </div>
                  ))}
                </div>
              ) : null}
              {turn.segments.length
                ? turn.segments.map((segment) => segment.response ? (
                    <div key={segment.id} className="v3-para" data-citation-reply>
                      <TranslatedMarkdown text={segment.response.text} sourceCwd={segment.response.sourceCwd} live={liveText(segment.response.id)} sessionId={sessionId} messageId={segment.response.id} />
                    </div>
                  ) : null)
                : turn.response && !turn.response.hasTools
                  ? <div className="v3-para" data-citation-reply><TranslatedMarkdown text={turn.response.text} sourceCwd={turn.response.sourceCwd} live={!!streaming} sessionId={sessionId} messageId={turn.response.id} /></div>
                  : null}
              <ToolSteps tools={turn.tools} approvalIds={approvalIds} glowId={glowId} />
            </>
          )}
  
          {runEnded ? <ReplySources /> : null}
          {remainingArtifacts.length || hasImageProgress ? <TurnArtifacts artifacts={remainingArtifacts} imageProgress={turn.imageProgress} sessionId={sessionId} messageId={turn.id} /> : null}
  
          <WorkflowCards turn={turn} scope={subagentScope} />
          <SubagentLine turn={turn} scope={subagentScope} />
          <SuggestedTaskCards tools={turn.tools} sessionId={sessionId} cwd={sessionCwd ?? undefined} readOnly={!!readOnly} />
          <MemorySavedLines tools={turn.tools} sessionId={sessionId} cwd={sessionCwd ?? undefined} readOnly={!!readOnly} />
          {tail && !readOnly ? <StreamPlanCard sessionId={sessionId} /> : null}
  
          {streaming ? errorCard : null}
          {streaming ? (
            <LiveRunNotice
              hasProcess={spreadEndsInGroup(processSegs)}
              preReply={preReply}
            />
          ) : null}
          {streaming && !turn.response && !commentary.length && !turn.tools.length && !turn.thinking ? <span className="v3-caret" aria-hidden>▍</span> : null}
          <div className="v3-result-shell ui-flow-root">
            {runEnded ? <TurnResult turn={runTurn} sessionId={sessionId} changes={changes} cwd={changeCwd} readOnly={readOnly} rewindOwner={rewindOwner} text={replyText(sourceTurn)} arrive={arrived} /> : null}
          </div>
          {decision && split?.reply && answer !== undefined ? <DecisionBlock arrive={arrived} question={decision.question} sourceCwd={split.reply.response?.sourceCwd} sessionId={sessionId} messageId={split.reply.response?.id ?? split.reply.id} answer={answer} outcome={outcome} readOnly={readOnly} /> : null}
          {streaming ? null : errorCard}
          {tail && !streaming && !readOnly && !turn.error ? <QuotaResumeNotice sessionId={sessionId} /> : null}
          {tail && !streaming && !readOnly ? <SessionTimerRows sessionId={sessionId} /> : null}
          {runEnded ? <TurnMeta turn={sourceTurn} readOnly={readOnly} segments={runTurn.segments} waitMs={runTurn.waitMs} elapsedMs={turnElapsedMs} alertFailures={failuresAlert} folded={folded && processSegs.length > 0} /> : null}
          {compactionSpot !== null ? <CompactCommandEcho /> : null}
          {showCompaction || (folded && compactionInProcess) ? <CompactionMarker /> : null}
        </div>
        </WebSearchTurnProvider>
      </article>
    </TranscriptViewScope.Provider>
  )
}

function keepSegment(segment: TurnSegment): TurnSegment {
  return segment
}

function ThinkingAvailability({ empty, model }: { empty: boolean; model?: string }): JSX.Element | null {
  const tt = useSessionText()
  const models = useStore((s) => s.models)
  const info = !empty && model ? findTurnModel(model, models) : undefined
  const unavailable = !!info && info.reasoning === false && info.reasoningStatus !== 'unknown'
  if (!empty && !unavailable) return null
  return (
    <div className="v3-think-note" role="note" data-state={empty ? 'empty' : 'unavailable'} data-testid="v3-thinking-note">
      <Icon name="brain" size={13} />
      <span>{empty ? tt('thinkingEmptyRecord') : tt('thinkingUnavailable', { model: info?.name || info?.id || '' })}</span>
    </div>
  )
}

function flowSegments(turn: AssistantTurn, commentary: readonly { id: string }[]): AssistantTurn['segments'] | null {
  if (!turn.segments.length) return null
  const toolCount = turn.segments.reduce((sum, seg) => sum + seg.tools.length, 0)
  if (toolCount !== turn.tools.length) return null
  const covered = new Set<string>()
  for (const seg of turn.segments) {
    for (const part of seg.commentary) covered.add(part.id)
    if (seg.response) covered.add(seg.response.id)
  }
  if (commentary.some((part) => !covered.has(part.id))) return null
  if (turn.response && !turn.response.hasTools && !covered.has(turn.response.id)) return null
  return turn.segments
}

type CopyState = 'idle' | 'copied' | 'failed'

function useCopyState(): [CopyState, (next: CopyState) => void] {
  const [copyState, setCopyState] = useState<CopyState>('idle')
  useEffect(() => {
    if (copyState === 'idle') return undefined
    const timer = window.setTimeout(() => setCopyState('idle'), 1600)
    return () => window.clearTimeout(timer)
  }, [copyState])
  return [copyState, setCopyState]
}

/** folded：上面的「已处理」一行写了用时和失败数，这里不再重复 */
function TurnMeta({ turn, readOnly, segments, waitMs, elapsedMs, alertFailures, folded }: { turn: AssistantTurn; readOnly: boolean; segments: readonly TurnSegment[]; waitMs?: number; elapsedMs?: number; alertFailures: boolean; folded: boolean }): JSX.Element | null {
  const t = useT()
  const models = useStore((s) => s.models)
  const [copyState, setCopyState] = useCopyState()
  const reply = replyText(turn)
  const summary = useMemo(() => processSummary(segments), [segments])
  const worked = summary.actions > 0
  const spentMs = elapsedMs ?? turn.elapsedMs
  const elapsed = spentMs && spentMs > 0 ? formatDuration(spentMs) : null
  // Antigravity 模型不在 pi 模型表里，跟子代理卡片一样用探测到的名字，别露出小写 id
  const antigravityName = useSubagentModelName(turn.model?.startsWith(`${ANTIGRAVITY_PROVIDER}/`) ? turn.model : undefined)
  const modelDisplay = turn.model ? (antigravityName ? { label: antigravityName, identity: turn.model } : turnModelLabel(turn.model, models)) : null
  const stopLabel = turn.terminalReason === 'stopped' ? t('act.stopped') : turn.terminalReason === 'interrupted' ? t('act.interrupted') : null
  if (!reply && !turn.timestamp && !turn.model && !stopLabel && !worked) return null
  const elapsedTip = elapsed ? `${elapsed} \u00b7 ${waitMs ? t('tok.elapsedWaitTip', { n: formatDuration(waitMs) }) : t('tok.elapsedTip')}` : undefined
  return (
    <div className="v3-msg-meta v3-turn-meta" data-testid="v3-turn-meta">
      {worked ? <TurnOperationTimeline actions={summary.actions} segments={segments} messageId={readOnly ? undefined : turn.sourceIds[0] ?? turn.id} /> : null}
      {stopLabel || (elapsed && !folded) ? <span className={stopLabel ? 'v3-msg-meta-stop v3-turn-receipt' : 'v3-turn-receipt'} data-sum={worked ? '' : undefined} title={elapsedTip} data-testid="v3-turn-receipt">{stopLabel ? <Icon name="stop" size={12} /> : turn.terminalReason === 'completed' && !turn.error && !turn.tools.some((call) => call.cancelled) ? <Icon name="check" size={12} /> : null}{stopLabel ?? elapsed}</span> : null}
      {worked && summary.failed && !folded ? <TurnOperationFailure segments={segments} failed={summary.failed} alert={alertFailures} /> : null}
      {worked ? <i className="v3-turn-meta-gap" aria-hidden="true" /> : null}
      {turn.timestamp ? <span className="v3-msg-meta-part" title={elapsedTip}><TurnClock timestamp={turn.timestamp} /></span> : null}
      {modelDisplay ? <span className="v3-act-model" title={elapsedTip ? `${modelDisplay.identity}\n${elapsedTip}` : modelDisplay.identity}>{modelDisplay.label}</span> : null}
      {reply && !readOnly ? (
        <MessageIconButton
          className="v3-msg-meta-copy"
          label={t(copyState === 'copied' ? 'turn.copied' : copyState === 'failed' ? 'turn.copyFailed' : 'turn.copy')}
          data-testid="v3-turn-copy"
          isDisabled={turn.streaming}
          onPress={() => void navigator.clipboard.writeText(reply).then(() => setCopyState('copied'), () => setCopyState('failed'))}
        >
          <Icon name={copyState === 'copied' ? 'check' : 'copy'} size={14} />
        </MessageIconButton>
      ) : null}
    </div>
  )
}

let clockFormats: { lang: string; cycle?: string; clock: Intl.DateTimeFormat; full: Intl.DateTimeFormat } | null = null

function turnClockFormats(): { clock: Intl.DateTimeFormat; full: Intl.DateTimeFormat } {
  const lang = currentLang()
  const cycle = timeFormatPreference()
  if (clockFormats?.lang !== lang || clockFormats.cycle !== cycle) clockFormats = {
    lang,
    cycle,
    clock: new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', ...hourCycleOption() }),
    full: new Intl.DateTimeFormat(lang, {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short', ...hourCycleOption()
    })
  }
  return clockFormats!
}

function TurnClock({ timestamp }: { timestamp: number }): JSX.Element | null {
  'use no memo' // 时间格式读当前语言
  const date = new Date(timestamp)
  if (!Number.isFinite(date.getTime())) return null
  const formats = turnClockFormats()
  const clock = formats.clock.format(date)
  const full = formats.full.format(date)
  return <time className="v3-time ui-num" dateTime={date.toISOString()} aria-label={full}>{clock}</time>
}
