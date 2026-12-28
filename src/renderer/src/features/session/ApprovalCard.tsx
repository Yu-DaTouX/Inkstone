import { useCallback, useEffect, useLayoutEffect, useRef, useState, type JSX, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useI18n, useT } from '../../i18n'
import { useStore } from '../../state/store'
import { isModalOpen } from '../../lib/modalLayer'
import { formatCountdown } from '../../../../shared/ui-timeout'
import { localizeApprovalText } from './approval-reason-text'
import { approvalBindsCommand, approvalCardText, approvalGrantsFolders, approvalSessionGrantable, type ApprovalAnswerIdentity, type ApprovalChoice, type ApprovalRequest } from '../../../../shared/approval'
import { Button, Kbd, TextArea } from '../../ui'
import { Card, CardActions, CardBody, CardCode, CardHead, CardMeta, CardStatus, CardTitle } from '../../ui/Card'
import { Menu, MenuItem, MenuPopup, MenuTrigger } from '../../ui-coss/menu'
import { Icon } from './Icon'
import { useSessionText } from './text'
import { useApprovalSlotClaimed, useClaimApprovalSlot } from './approval-slot'
import {
  allowsPointerPress,
  APPROVAL_ARM_MS,
  classifyApprovalShortcut,
  createApprovalArming,
  createApprovalGate,
  isActivationKey,
  isApprovalCommitKey,
  isApprovalMenuKey,
  isApprovingChoice,
  isEditableElement,
  ownsApproval,
  revealHiddenChars,
  type ApprovalArming,
  type ApprovalGate
} from './approval-keys'
import { cardFocusKeysText, useTypingDeferredFocus } from './typing-guard'
import { isMacPlatform } from '../../app/shortcuts'
import { useTicker } from './subagent-actions'
import { useSubagentModelName } from './subagent-model-name'
import { approvalRisk } from './approval-risk'
import { dropAskDraft, useAskDrafts } from './ask-drafts'
import './approval.css'

function approvalFocusTarget(card: HTMLElement): HTMLElement {
  return card.querySelector<HTMLElement>('[data-testid="v3-approval-deny"]') ?? card
}

function approvalIdentity(request: ApprovalRequest): ApprovalAnswerIdentity | undefined {
  return request.owner || request.revision !== undefined
    ? { ...(request.owner ? { owner: request.owner } : {}), ...(request.revision !== undefined ? { revision: request.revision } : {}) }
    : undefined
}

function shortCwd(cwd: string): string {
  const parts = cwd.split(/[\\/]+/).filter(Boolean)
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : cwd
}

function hasMoreBelow(node: HTMLElement): boolean {
  return node.scrollHeight - node.scrollTop - node.clientHeight > 2
}

function overlayOutside(card: HTMLElement | null): boolean {
  return isModalOpen() || [...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="menu"], [role="listbox"]')]
    // 窄窗口的右侧浮层收起后仍有排版，只是 visibility: hidden，不能算挡着
    .some((element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden' && !card?.contains(element))
}

export function ApprovalCard({ inline = false }: { inline?: boolean } = {}): JSX.Element | null {
  const currentId = useStore((s) => s.approvals[0]?.id ?? null)
  useClaimApprovalSlot(inline ? currentId : null)
  const claimed = useApprovalSlotClaimed(currentId)
  if (!currentId || (!inline && claimed)) return null
  return <ApprovalCardBody inline={inline} />
}

function ApprovalCardBody({ inline }: { inline: boolean }): JSX.Element | null {
  const t = useT()
  const tt = useSessionText()
  const zh = useI18n().lang !== 'en-US'
  const approvals = useStore((s) => s.approvals)
  const answerApproval = useStore((s) => s.answerApproval)
  const session = useStore((s) => s.session)
  const sessions = useStore((s) => s.sessions)
  const runners = useStore((s) => s.runners)
  const titles = useStore((s) => s.titles)
  const manualTitles = useStore((s) => s.manualTitles)
  const switchSession = useStore((s) => s.switchSession)
  const current = approvals[0]
  const currentSubagentId = current?.subagentId
  const child = useStore(
    useShallow((s) => {
      if (!currentSubagentId) return null
      const run = s.subagents.find((item) => item.id === currentSubagentId)
      if (!run) return null
      return { parentRunId: run.parentRunId, parentSessionId: run.parentSessionId, model: run.model, task: run.task }
    })
  )
  const childModelName = useSubagentModelName(child?.model)
  const cardRef = useRef<HTMLDivElement>(null)
  const feedbackRef = useRef<HTMLDivElement>(null)
  const [bodyMore, setBodyMore] = useState(false)
  const gateRef = useRef<ApprovalGate | null>(null)
  if (!gateRef.current) gateRef.current = createApprovalGate()
  const armingRef = useRef<ApprovalArming | null>(null)
  if (!armingRef.current) armingRef.current = createApprovalArming()
  const [armed, setArmed] = useState(false)
  // 点「拒绝」后先在原位展开可选的理由框，再确认拒绝；键盘的 Esc / Alt+N 仍直接拒绝
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [moreOpen, setMoreOpen] = useState(false)
  const keyStateRef = useRef({ denying: false, feedback: '', hasMore: false })
  const active = !!current
  const visibleDetail = revealHiddenChars(current?.detail ?? '')
  const batchable = current && current.sessionGrant !== false
    ? approvals.filter((item) => item.sessionGrant !== false)
    : []
  const deferred = useTypingDeferredFocus(cardRef, active ? current?.id : null, approvalFocusTarget, false)
  const now = useTicker(active && !!current?.createdAt)
  const heldRef = useRef<string | null>(null)

  const holdClock = useCallback((): void => {
    const request = current
    if (!request || request.expiresAt === undefined || request.held || heldRef.current === request.id) return
    heldRef.current = request.id
    void window.yan.holdApproval(request.id, request.owner ? { owner: request.owner } : undefined).catch(() => undefined)
  }, [current])

  const answer = useCallback(
    (choice: ApprovalChoice, reason?: string): void => {
      const request = current
      const id = request?.id
      if (!id) return
      if (!ownsApproval(useStore.getState().approvals, id)) return
      if (isApprovingChoice(choice) && !armingRef.current?.isArmed(id)) return
      const gate = gateRef.current
      if (!gate || !gate.begin(id)) return
      let result: Promise<unknown>
      try {
        result = Promise.resolve(answerApproval(id, choice, approvalIdentity(request), reason))
      } catch {
        gate.release(id)
        return
      }
      void result.catch(() => undefined).finally(() => gate.release(id))
    },
    [current, answerApproval]
  )

  const allowBatch = useCallback((): void => {
    const request = current
    const id = request?.id
    if (!id || request.sessionGrant === false) return
    const live = new Set(useStore.getState().approvals.map((item) => item.id))
    const batch = approvals.filter((item) => live.has(item.id) && item.sessionGrant !== false)
    if (batch.length < 2 || !ownsApproval(batch, id)) return
    if (!armingRef.current?.isArmed(id)) return
    const gate = gateRef.current
    if (!gate) return
    for (const item of batch) {
      if (!gate.begin(item.id)) continue
      void Promise.resolve(answerApproval(item.id, 'once', approvalIdentity(item)))
        .catch(() => undefined)
        .finally(() => gate.release(item.id))
    }
  }, [current, approvals, answerApproval])

  useEffect(() => {
    if (!active) return undefined
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return
      const card = cardRef.current
      if (feedbackRef.current && event.target instanceof Node && feedbackRef.current.contains(event.target)) return
      // 下拉自己处理方向键、回车和 Esc；Esc 关下拉后焦点回到卡内，不能再被当成拒绝
      if (event.target instanceof Element && event.target.closest('[role="menu"]')) return
      const keys = keyStateRef.current
      const reason = keys.feedback.trim() || undefined
      if (event.key === 'Escape') {
        if (!card?.contains(document.activeElement)) return
        event.preventDefault()
        answer('deny', reason)
        return
      }
      if (isApprovalMenuKey(event, overlayOutside(card))) {
        if (!keys.hasMore || keys.denying) return
        event.preventDefault()
        setMoreOpen(true)
        return
      }
      if (isApprovalCommitKey(event, {
        modalOpen: overlayOutside(card),
        insideCard: !!card?.contains(document.activeElement),
        editableFocus: isEditableElement(document.activeElement)
      })) {
        event.preventDefault()
        // 理由框展开时 Ctrl+Enter 是「确认拒绝」，不能变成允许
        if (keys.denying) answer('deny', reason)
        else answer('once')
        return
      }
      if (!event.altKey || !['y', 'n'].includes(event.key.toLowerCase())) return
      const chosen = classifyApprovalShortcut(event, overlayOutside(card))
      if (!chosen || (chosen === 'once' && keys.denying)) return
      event.preventDefault()
      if (chosen === 'deny') answer('deny', reason)
      else answer(chosen)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, answer])

  const onKeyDownCapture = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    holdClock()
    const native = event.nativeEvent
    if (event.ctrlKey || event.metaKey) return
    if (isEditableElement(event.target as Element)) return
    // 下拉（经 portal 冒泡回来）和下拉按钮可以用回车、空格：它们只打开范围列表或是用户已经点开列表后的选择
    if ((event.target as Element).closest?.('[role="menu"], [data-approval-more]')) return
    if (!isActivationKey({ key: event.key, isComposing: native.isComposing, keyCode: native.keyCode })) return
    event.preventDefault()
    event.stopPropagation()
  }

  const armId = current?.id
  // 卡片节点在审批之间复用：换下一张时正文回到顶部，从命令开头看起。
  useLayoutEffect(() => {
    const body = cardRef.current?.querySelector<HTMLElement>('.v3-approval-body')
    if (body) body.scrollTop = 0
  }, [armId])
  useEffect(() => {
    armingRef.current?.arm(armId)
    setArmed(false)
    // 切会话回来，填了一半的拒绝理由还在
    const saved = armId ? useAskDrafts.getState().feedback[armId] : undefined
    setFeedbackOpen(saved?.open ?? false)
    setFeedback(saved?.text ?? '')
    setMoreOpen(false)
    if (!armId) return undefined
    const timer = setTimeout(() => setArmed(true), APPROVAL_ARM_MS + 16)
    return () => clearTimeout(timer)
  }, [armId])

  useEffect(() => {
    const node = cardRef.current?.querySelector<HTMLElement>('.v3-approval-body')
    if (!node) return undefined
    const measure = (): void => {
      setBodyMore(hasMoreBelow(node))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    for (const child of node.children) observer.observe(child)
    return () => observer.disconnect()
  }, [armId, feedbackOpen, active])

  const onBodyScroll = (event: React.UIEvent<HTMLDivElement>): void => {
    setBodyMore(hasMoreBelow(event.currentTarget))
  }

  if (!current || !active) return null

  const originRunId = child?.parentRunId ?? current.runId
  const runner = runners.find((run) => originRunId && (run.runId ?? run.id) === originRunId)
  const originSessionId = child?.parentSessionId ?? current.sessionId
  const isCurrent = !!originSessionId && [session?.sessionId, session?.conversationId].includes(originSessionId)
  const source = sessions.find((item) => (originSessionId && item.id === originSessionId) || (runner?.sessionFile && item.path === runner.sessionFile))
  const sourcePath = source?.path ?? runner?.sessionFile ?? (isCurrent ? session?.conversationFile ?? session?.sessionFile : undefined)
  const sourceName = source
    ? manualTitles[source.id] || titles[source.id] || source.title
    : isCurrent ? t('approval.currentSource') : t('approval.unknownSource')
  const viewSource = async (): Promise<void> => {
    if (!sourcePath) return
    if (sourcePath !== (session?.conversationFile ?? session?.sessionFile)) await switchSession(sourcePath)
  }

  const risky = current.kind === 'danger' || current.kind === 'outside' || current.kind === 'delete'
  const risk = approvalRisk(current)
  const rememberLabel = current.kind === 'outside' ? t('approval.rememberDirs') : ''
  const timed = current.expiresAt !== undefined && !current.held
  const waited = !timed && !current.held && current.createdAt ? formatCountdown(Math.max(0, now - current.createdAt)) : ''
  const clock = current.held
    ? t('approval.held')
    : timed ? t(current.onTimeout === 'deny' ? 'approval.countdownDeny' : 'approval.countdownReview', { time: formatCountdown(Math.max(0, (current.expiresAt ?? now) - now)) }) : ''
  // 别的会话的审批：卡头直接写那个会话的名字，点一下跳过去；正文不再重复一行「来自」
  const foreign = !isCurrent && !!originSessionId
  const showSource = (!isCurrent && !foreign) || !!current.subagentId
  const lang = zh ? 'zh-CN' : 'en-US'
  const cardText = approvalCardText(current)
  const headline = localizeApprovalText(cardText.headline, lang)
  const reasons = cardText.reasons.map((reason) => localizeApprovalText(reason, lang))
  const clickOnly = (action: () => void) => (event: { pointerType?: string | null }): void => {
    if (!allowsPointerPress(event.pointerType)) return
    action()
  }
  const denyWithFeedback = (): void => {
    answer('deny', feedback.trim() || undefined)
  }
  const rememberFeedback = (next: { open: boolean; text: string }): void => {
    if (current?.id) useAskDrafts.getState().saveFeedback(current.id, next)
  }
  const openFeedback = (): void => {
    setFeedbackOpen(true)
    rememberFeedback({ open: true, text: feedback })
  }
  const closeFeedback = (): void => {
    setFeedback('')
    setFeedbackOpen(false)
    if (current?.id) dropAskDraft(current.id)
  }

  // 「允许」旁下拉里的其余范围，从窄到宽
  const scopes: { id: string; icon: 'layers' | 'message' | 'folder'; label: string; description: ReactNode; title?: string; run: () => void }[] = []
  if (batchable.length > 1) {
    scopes.push({ id: 'batch', icon: 'layers', label: t('approval.allowBatch'), description: t('approval.allowBatchDesc', { n: batchable.length }), title: batchable.map((item) => item.title).join('\n'), run: allowBatch })
  }
  const messaging = current.kind === 'message'
  if (messaging && approvalSessionGrantable(current)) {
    scopes.push({ id: 'session', icon: 'message', label: foreign ? t('approval.sessionThere') : tt('messageSession'), description: tt('messageSessionDesc'), run: () => answer('session') })
  } else if (approvalSessionGrantable(current)) {
    const command = approvalBindsCommand(current)
    scopes.push({
      id: 'session',
      icon: 'message',
      label: t(command ? (foreign ? 'approval.sessionCommandThere' : 'approval.sessionCommand') : foreign ? 'approval.sessionThere' : 'approval.session'),
      description: t(command ? 'approval.sessionCommandDesc' : approvalGrantsFolders(current) ? 'approval.sessionFoldersDesc' : foreign ? 'approval.sessionThereDesc' : 'approval.sessionDesc'),
      ...(command ? { title: t('approval.sessionCommandTip') } : {}),
      run: () => answer('session')
    })
  }
  if (current.canRemember && rememberLabel) {
    const dirs = current.rememberDirs ?? []
    scopes.push({
      id: 'remember',
      icon: 'folder',
      label: rememberLabel,
      description: <>{t('approval.rememberDirsDesc')}{dirs.map((dir) => <span key={dir} className="v3-approval-dir">{dir}</span>)}</>,
      title: dirs.join('\n'),
      run: () => answer('remember')
    })
  }
  keyStateRef.current = { denying: feedbackOpen, feedback, hasMore: scopes.length > 0 }

  // 别的会话的审批：卡片上方一行「会话名 · 等你确认」，弯线连进卡片，点一下跳过去
  const origin = foreign ? (
    <button
      type="button"
      className="v3-approval-origin"
      data-testid="v3-approval-origin"
      title={t('approval.viewSource')}
      disabled={!sourcePath}
      onClick={() => void viewSource()}
    >
      <Icon name="message" size={14} />
      <span className="v3-approval-origin-name">{sourceName}</span>
      <span className="v3-approval-origin-state">· {tt('awaitApproval')}</span>
    </button>
  ) : null

  return (
    <>
    {origin}
    <Card
      ref={cardRef}
      padding="md"
      tone={risky ? 'ask' : undefined}
      className={`v3-approval ${risky ? 'risky' : ''}`}
      role="alertdialog"
      aria-label={headline}
      data-testid="v3-approval"
      data-kind={current.kind}
      data-inline={inline ? '1' : undefined}
      data-armed={armed ? '1' : '0'}
      data-risk={risk}
      data-foreign={foreign ? '1' : undefined}
      onKeyDownCapture={onKeyDownCapture}
      onPointerDownCapture={holdClock}
      onWheelCapture={holdClock}
    >
      <CardHead className="v3-approval-head">
        {foreign ? null : (
          <CardStatus tone="ask" icon={<Icon name={risky ? 'alert' : 'shield'} size={14} />}>{tt('awaitApproval')}</CardStatus>
        )}
        <CardTitle className="v3-approval-title" title={cardText.headline === current.title ? undefined : [...new Set([current.title, ...current.reasons.slice(0, 1)])].join('\n')}>{headline}</CardTitle>
        {waited || clock || approvals.length > 1 ? (
          <CardMeta>
            {clock ? (
              <span className="v3-approval-wait" data-testid="v3-approval-countdown" data-held={current.held ? '1' : undefined} title={timed ? t('approval.countdownTip') : undefined}>
                <Icon name="clock" size={12} /><span className="ui-num">{clock}</span>
              </span>
            ) : null}
            {waited ? <span className="v3-approval-wait"><Icon name="clock" size={12} /><span className="ui-num">{waited}</span></span> : null}
            {approvals.length > 1 ? <span data-testid="v3-approval-count">{t('approval.more', { n: approvals.length - 1 })}</span> : null}
          </CardMeta>
        ) : null}
      </CardHead>

      <CardBody
        className="v3-approval-body"
        data-more={bodyMore || undefined}
        onScroll={onBodyScroll}
      >
        {showSource ? (
          <div className="v3-approval-source" data-testid="v3-approval-source">
            <span>{t('approval.source', { name: sourceName })}</span>
            {current.subagentId ? <span>{t('approval.childSource', { name: childModelName || current.subagentId })}</span> : null}
            {sourcePath && !isCurrent ? <Button size="sm" variant="ghost" data-testid="v3-approval-view-source" onPress={() => void viewSource()}>{t('approval.viewSource')}</Button> : null}
          </div>
        ) : null}

        {child?.task ? (
          <div className="v3-approval-why" data-testid="v3-approval-task" title={child.task}>
            <span className="v3-approval-why-label">{zh ? '子 Agent 任务' : 'Subagent task'}</span>
            <span>{child.task.split('\n').find((line) => line.trim())?.trim() ?? child.task}</span>
          </div>
        ) : null}

        {reasons.length ? (
          <ul className="v3-approval-reasons" data-testid="v3-approval-reasons" aria-label={zh ? '为什么需要确认' : 'Why this needs approval'}>
            {reasons.map((reason, i) => <li key={i}>{reason}</li>)}
          </ul>
        ) : null}

        {current.cwd ? <div className="v3-approval-cwd" title={tt('approvalCwd', { cwd: current.cwd })}><Icon name="folder" size={14} /><span>{shortCwd(current.cwd)}</span></div> : null}

        {current.detail ? (
          <CardCode
            className="v3-approval-detail"
            data-testid="v3-approval-detail"
            title={visibleDetail}
          >
            {visibleDetail}
          </CardCode>
        ) : null}

        {deferred ? (
          <p className="v3-typing-defer" role="status" data-testid="v3-typing-defer">
            {t('session.typingDefer.hint', { keys: cardFocusKeysText(isMacPlatform()) })}
          </p>
        ) : null}

        {feedbackOpen ? (
          <div className="v3-approval-feedback" data-testid="v3-approval-feedback">
            <TextArea
              ref={feedbackRef}
              autoFocus
              textAreaClassName="v3-approval-feedback-input"
              value={feedback}
              rows={3}
              spellCheck={false}
              aria-label={t('approval.feedbackLabel')}
              placeholder={t('approval.feedbackPh')}
              data-testid="v3-approval-feedback-input"
              onChange={(value) => {
                setFeedback(value)
                rememberFeedback({ open: true, text: value })
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
                  event.continuePropagation()
                  return
                }
                if (event.key === 'Escape') {
                  event.preventDefault()
                  event.stopPropagation()
                  closeFeedback()
                  return
                }
                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault()
                  event.stopPropagation()
                  denyWithFeedback()
                  return
                }
                event.continuePropagation()
              }}
            />
          </div>
        ) : null}
      </CardBody>

      <CardActions
        className="v3-approval-foot"
        data-denying={feedbackOpen ? '1' : undefined}
        lead={
          feedbackOpen ? (
            <Button variant="ghost" data-testid="v3-approval-feedback-cancel" onPress={closeFeedback}>{t('approval.feedbackCancel')}</Button>
          ) : (
            <Button
              data-testid="v3-approval-deny"
              aria-keyshortcuts="Alt+N Escape"
              title={t('approval.feedbackTip')}
              onPress={clickOnly(openFeedback)}
            >
              {messaging ? tt('messageDecline') : t('approval.deny')}
            </Button>
          )
        }
      >
        {feedbackOpen ? (
          <Button data-testid="v3-approval-feedback-deny" aria-keyshortcuts="Control+Enter Alt+N" onPress={clickOnly(denyWithFeedback)}>
            {t(feedback.trim() ? 'approval.feedbackDeny' : 'approval.denyConfirm')}
            <Kbd className="v3-approval-kbd">Ctrl ↵</Kbd>
          </Button>
        ) : (
          <div className="v3-approval-split" role="group" aria-label={t('approval.allowGroup')} data-split={scopes.length ? '1' : undefined}>
            <Button variant="primary" data-testid="v3-approval-once" aria-keyshortcuts="Control+Enter Alt+Y" onPress={clickOnly(() => answer('once'))}>
              {messaging ? tt('messageSend') : t('approval.once')}
              <Kbd className="v3-approval-kbd">Ctrl ↵</Kbd>
            </Button>
            {scopes.length ? (
              <Menu open={moreOpen} onOpenChange={setMoreOpen}>
                <MenuTrigger
                  render={
                    <button
                      type="button"
                      className="ui-btn ui-btn--primary v3-approval-more"
                      data-approval-more=""
                      data-testid="v3-approval-more"
                      aria-label={t('approval.moreScopes')}
                      aria-keyshortcuts="Alt+ArrowDown"
                      title={t('approval.moreScopesTip')}
                    />
                  }
                >
                  <Icon name="chevron-down" size={14} />
                </MenuTrigger>
                <MenuPopup side="top" align="end" className="v3-approval-scopes" testId="v3-approval-more-menu" aria-label={t('approval.moreScopes')}>
                  {scopes.map((scope) => (
                    <MenuItem
                      key={scope.id}
                      id={scope.id}
                      data-testid={`v3-approval-${scope.id}`}
                      icon={<Icon name={scope.icon} size={14} />}
                      description={scope.description}
                      title={scope.title}
                      onClick={scope.run}
                    >
                      {scope.label}
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
            ) : null}
          </div>
        )}
      </CardActions>
    </Card>
    </>
  )
}
