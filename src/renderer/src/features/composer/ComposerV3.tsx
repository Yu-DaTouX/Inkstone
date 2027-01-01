import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX } from 'react'
import { useI18n, useT } from '../../i18n'
import { pendingSendsForView, useStore } from '../../state/store'
import { ComposerFrame } from '../../t3/components/chat/ComposerFrame'
import {
  ComposerAttachmentFileList,
  ComposerAttachButton,
  ComposerAttachmentMediaRow
} from '../../t3/components/chat/ComposerAttachmentStrip'
import { ComposerControlsBar } from '../../t3/components/chat/ComposerControlsBar'
import { ComposerNotice } from '../../t3/components/chat/ComposerPromptLengthValidation'
import { ButtonSlot } from './ButtonSlot'
import { ComposerPrimaryActions } from '../../t3/components/chat/ComposerPrimaryActions'
import {
  ContextWindowMeter,
  ContextWindowMeterPlaceholder
} from '../../t3/components/chat/ContextWindowMeter'
import { ComposerStashMenuV3, composerStashFrameProps } from '../../t3/components/chat/ComposerStashMenuV3'
import { ProviderModelPicker } from '../../t3/components/chat/ProviderModelPicker'
import { QueuedRunsControl } from '../../t3/components/chat/QueuedRunsControl'
import { PlanCard } from './PlanCard'
import { ShellModeTag } from './ShellModeTag'
import { ComputerGrantBar } from './ComputerGrantBar'
import { Badge, Kbd, KbdGroup } from '../../ui'
import { AskDock } from '../session/AskDock'
import { useQueueEditor } from './use-queue-editor'
import { composerQuestion, noteComposerText, useComposerFormPage, useComposerQuestionTitle } from '../session/question-composer'
import { usePastedTextAttach } from './use-pasted-text'
import { SuggestedReplies } from './SuggestedReplies'
import { PROMPT_SUGGESTION_STATUS_KEY, replyPair, suggestionKeyAction, takesOutsideTab, visibleSuggestion } from './prompt-suggestion'
import { ComposerVoiceButton } from '../../t3/components/chat/ComposerVoiceButton'
import { setComposerEditorHandle } from '../../t3/components/chat/composerEventScope'
import { useAttachmentAdapter } from '../../t3/adapters/composer-attachments'
import { attachMessageImages, parseMessageClipboard } from '../../state/message-images'
import { FileDropOverlay, useFileDropZone } from './FileDropZone'
import { attachDroppedFiles, captureDroppedFiles, type DroppedFiles } from './drop-attach'
import { createAttachmentHoldStash } from './attachment-hold-stash'
import { composerSubmitIdentity, type ComposerSubmitIdentity } from '../../state/composer-recovery'
import { useComposerSubmitAdapter } from '../../t3/adapters/composer-submit'
import { useContextCompactAdapter, useContextWindowSnapshot } from '../../t3/adapters/context'
import { useComposerModelAdapter } from '../../t3/adapters/composer-model'
import { useComposerModelEntry } from '../../t3/adapters/composer-no-model'
import { usePromptStashAdapter } from '../../t3/adapters/composer-stash'
import { useComposerNotice } from '../../t3/adapters/notice'
import { ComposerEditor, type ComposerEditorChange, type ComposerEditorHandle } from './ComposerEditor'
import {
  ComposerCommandMenu,
  composerSuggestionOptionId,
  type ComposerCommandItem
} from '../../t3/components/chat/ComposerCommandMenu'
import { ComposerCommandMenuLayer } from '../../t3/components/chat/ComposerCommandMenuLayer'
import { useComposerControlsLayout } from './composer-controls-layout'
import {
  ESC_ARM_WINDOW_MS,
  STRAY_ENTER_MS,
  createCompositionGuard,
  isComposingKey,
  planComposerKey,
  roundRunningOf,
  viewRunnerRunning,
  plainEnterSends,
  swallowStrayEnter,
  type ComposerKeyEvent,
  type ComposerPasteEvent
} from './composer-keys'
import { composerMode, composerPlaceholderKey, slashGroupOf, type SlashGroup } from './composer-layout'
import { appendBlock, hasComposerText, prependBlock, type ComposerAtomSpec, type TextSelection } from './composer-text'
import {
  INITIAL_PROMPT_HISTORY,
  humanPrompts,
  promptHistoryStep,
  queueRecallTarget,
  type PromptHistoryNav
} from './prompt-history'
import { useCompletion, firstClause } from './useCompletion'
import { useSessionQuoteDrop } from './use-session-quote'
import { imageRefLabel, imageRefPrefix, renumberImageRefsAfterRemoval } from './image-refs'
import { ImageViewer } from './image-viewer'
import { ComposerHeightHandle } from './ComposerHeightHandle'
import { PendingModelChange } from './PendingModelChange'
import { ComposerWidthHandles } from './ComposerWidthHandles'
import { writeDraftAttachments } from '../../state/slices/queue-recovery'
import { loadDraft, restoreDraft, saveDraft } from './draft-store'
import { COMPUTER_MENTION } from '../../../../shared/computer-mention'
import './composer.css'
import './ComposerV3.css'

let consumedComposerFocus = 0
let attachmentsConversation: string | null = null

const AttachmentMediaRow = memo(ComposerAttachmentMediaRow)
const AttachmentFileList = memo(ComposerAttachmentFileList)
const AttachButton = memo(ComposerAttachButton)
const VoiceButton = memo(ComposerVoiceButton)
const QueueControl = memo(QueuedRunsControl)

function slashGroupLabel(t: ReturnType<typeof useT>, group: SlashGroup): string {
  return t(({
    common: 'composer.src.common',
    advanced: 'composer.src.advanced',
    extension: 'composer.src.extension',
    skill: 'composer.src.skill',
    prompt: 'composer.src.prompt'
  } as const)[group])
}

function baseName(path: string): string {
  const trimmed = path.endsWith('/') ? path.slice(0, -1) : path
  const at = trimmed.lastIndexOf('/')
  return at < 0 ? path : path.slice(at + 1)
}

function dirName(path: string): string {
  const trimmed = path.endsWith('/') ? path.slice(0, -1) : path
  const at = trimmed.lastIndexOf('/')
  return at < 0 ? '' : trimmed.slice(0, at)
}

const ComposerModelControls = memo(function ComposerModelControls(): JSX.Element {
  const t = useT()
  const model = useComposerModelAdapter()
  const entry = useComposerModelEntry()
  const layout = useComposerControlsLayout()
  return (
    <>
      <span ref={layout.attachHost} hidden aria-hidden />
      <ComposerControlsBar
        modelPicker={(menu) => (
          <ProviderModelPicker
            activeInstanceId={model.activeInstanceId}
            model={entry === 'current' ? model.model : ''}
            activeModelName={model.activeModelName}
            switching={model.switching}
            instanceEntries={model.instanceEntries}
            modelOptionsByInstance={model.modelOptionsByInstance}
            favoriteKeys={model.favoriteKeys}
            onInstanceModelChange={model.select}
            onToggleFavorite={model.toggleFavorite}
            onReorderInstances={model.reorderInstances}
            onOpenProviderSetup={model.openProviderSetup}
            isComposerOwned
            open={menu.open}
            onOpenChange={(open) => {
              if (open) model.discoverAntigravity()
              menu.onOpenChange(open)
            }}
            aside={menu.aside}
            triggerBadge={menu.badge}
            footer={menu.footer}
          />
        )}
        collapsed={false}
        hidden={!layout.visible}
        measuredHiddenBlockCount={layout.hiddenBlockCount}
        iconOnlyBlockCount={layout.iconOnlyBlockCount}
        showProviderUnavailable={entry === 'connect'}
        hideTraits={entry !== 'current'}
        providerSetupLabel={t('composer.t3.picker.connectModel')}
        onOpenProviderSetup={model.openProviderSetup}
      />
    </>
  )
})

const ComposerContextMeter = memo(function ComposerContextMeter(): JSX.Element {
  const usage = useContextWindowSnapshot()
  const compact = useContextCompactAdapter()
  return usage ? (
    <ContextWindowMeter
      usage={usage}
      modelDisplayName={compact.modelDisplayName}
      onCompact={compact.onCompact}
      compactDisabled={compact.compactDisabled}
      compactDisabledReason={compact.compactDisabledReason}
    />
  ) : <ContextWindowMeterPlaceholder />
})

export function ComposerV3(): JSX.Element {
  const t = useT()
  const [value, setValue] = useState('')
  const [cursor, setCursor] = useState<number | null>(null)
  const [previewId, setPreviewId] = useState<string | null>(null)
  const editorRef = useRef<ComposerEditorHandle>(null)
  const attachments = useAttachmentAdapter()
  const notice = useComposerNotice(value)
  const rootRef = useRef<HTMLDivElement>(null)
  const compositionGuard = useRef(createCompositionGuard())
  const dropStash = useRef(createAttachmentHoldStash<DroppedFiles, ComposerSubmitIdentity>())
  const sendBusyRef = useRef(false)
  const deliverDropped = useCallback((dropped: DroppedFiles, owner: ComposerSubmitIdentity): void => {
    attachDroppedFiles(dropped, owner, (names) =>
      useStore.getState().notify('error', t('attachment.skipped', { names: names.join(', ') }))
    )
  }, [t])
  const dropZone = useFileDropZone(rootRef, (data) => {
    const dropped = captureDroppedFiles(data)
    if (!dropped) return
    const owner = composerSubmitIdentity(useStore.getState())
    if (sendBusyRef.current) dropStash.current.hold(dropped, owner)
    else deliverDropped(dropped, owner)
  })
  useSessionQuoteDrop(rootRef)
  const attachPastedText = usePastedTextAttach(rootRef)
  const stash = usePromptStashAdapter({
    value,
    rootRef,
    onStashed: () => {
      setValue('')
      useStore.getState().clearAttachments()
    }
  })
  const stashFrame = composerStashFrameProps(stash, t)
  const submitAdapter = useComposerSubmitAdapter({
    value,
    clearText: () => setValue(''),
    restoreText: (text) => setValue(text),
    focusComposer: () => editorRef.current?.focus({ preventScroll: true }),
    onMoved: (from, to) => dropStash.current.move(from, to)
  })
  sendBusyRef.current = submitAdapter.isSendBusy
  useEffect(() => {
    if (submitAdapter.isSendBusy) return
    for (const held of dropStash.current.flush()) deliverDropped(held.item, held.owner)
  }, [submitAdapter.isSendBusy, deliverDropped])
  const deliverRef = useRef(deliverDropped)
  deliverRef.current = deliverDropped
  // 并排窗口切到另一侧会卸载输入条，还没释放的先写回各自会话的草稿
  useEffect(() => {
    const stash = dropStash.current
    return () => {
      for (const held of stash.flush()) deliverRef.current(held.item, held.owner)
    }
  }, [])
  const { lang } = useI18n()
  const sessionId = useStore((s) => s.session?.sessionId)

  useEffect(() => {
    setComposerEditorHandle({
      current: {
        focusAtEnd: () => {
          const editor = editorRef.current
          if (!editor) return
          editor.focus()
          editor.setSelection(editor.getText().length)
        }
      }
    })
    return () => setComposerEditorHandle(null)
  }, [])

  const prefix = imageRefPrefix(lang)
  const labelFor = useCallback((index: number) => imageRefLabel(prefix, index + 1), [prefix])

  const { images, files, remove: removeAttachment } = attachments
  const preview = previewId ? images.find((item) => item.id === previewId) : undefined

  const removeImage = useCallback(
    (id: string) => {
      const index = images.findIndex((item) => item.id === id)
      setValue((draft) => (index < 0 ? draft : renumberImageRefsAfterRemoval(draft, index + 1)))
      removeAttachment(id)
    },
    [images, removeAttachment]
  )
  const previewFile = useCallback((id: string): void => {
    const file = files.find((item) => item.id === id)
    if (file?.path) void useStore.getState().previewFile(file.path)
  }, [files])

  const [composing, setComposing] = useState(false)
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null)
  const [historyNav, setHistoryNav] = useState<PromptHistoryNav | null>(null)
  const historyRef = useRef(INITIAL_PROMPT_HISTORY)
  const strayEnterUntil = useRef(-Infinity)
  const lastEsc = useRef(0)
  const [escArmed, setEscArmed] = useState(false)
  const escArmedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (escArmedTimer.current) clearTimeout(escArmedTimer.current)
  }, [])
  const armEscAbort = useCallback((armed: boolean, ms = 0): void => {
    if (escArmedTimer.current) clearTimeout(escArmedTimer.current)
    escArmedTimer.current = armed ? setTimeout(() => setEscArmed(false), ms) : null
    setEscArmed(armed)
  }, [])
  const commands = useStore((s) => s.commands)
  const composerFocus = useStore((s) => s.composerFocus)
  const composerInsert = useStore((s) => s.composerInsert)
  const editorInject = useStore((s) => s.editorInject)
  const queueRestore = useStore((s) => s.queueRestore)
  const abort = useStore((s) => s.abort)
  const sendKey = useStore((s) => s.settings?.sendKey ?? 'auto')
  const historyKey = useStore(
    (s) => s.peekedSessionId ?? s.session?.conversationId ?? s.session?.sessionId ?? ''
  )
  const roundRunning = useStore((s) =>
    roundRunningOf({
      runnerRunning: viewRunnerRunning(s),
      isStreaming: s.session?.isStreaming,
      isCompacting: s.session?.isCompacting
    })
  )
  const compacting = useStore((s) => !!s.session?.isCompacting)
  const antigravity = useStore((s) => s.session?.model?.provider === 'antigravity')

  const armStrayEnter = useCallback((): void => {
    strayEnterUntil.current = Date.now() + STRAY_ENTER_MS
  }, [])

  useEffect(() => {
    armStrayEnter()
  }, [armStrayEnter])

  useLayoutEffect(() => {
    setMenuAnchor(
      rootRef.current?.querySelector<HTMLElement>('[data-chat-composer-main-surface="true"]') ?? null
    )
  }, [])

  useEffect(() => {
    historyRef.current = { ...INITIAL_PROMPT_HISTORY, resetKey: historyKey }
    setHistoryNav(null)
  }, [historyKey])

  useEffect(() => {
    if (composerFocus.tick === consumedComposerFocus) return
    if (composerFocus.sessionId && composerFocus.sessionId !== sessionId) return
    consumedComposerFocus = composerFocus.tick
    armStrayEnter()
    requestAnimationFrame(() => editorRef.current?.focus({ preventScroll: true }))
  }, [composerFocus, sessionId, armStrayEnter])

  const draftKey = useStore((s) => {
    if (s.peekedSessionId) return s.peekedSessionId
    const runner = s.runners.find((item) => (item.runId ?? item.id) === s.activeRunnerId)
    const sid = s.session?.sessionId ?? runner?.sessionId
    return sid || (s.activeRunnerId ? `run:${s.activeRunnerId}` : '')
  })
  const conversationKey = useStore((s) => s.peekedSessionId ?? s.session?.conversationId) ?? draftKey
  const storeAttachments = useStore((s) => s.attachments)
  const queueEditor = useQueueEditor(draftKey, value, (text) => {
    setValue(text)
    placeCursor(text.length)
  })
  const { edit: editing, draftText: ordinaryDraft } = queueEditor
  const setSessionDraft = useStore((s) => s.setSessionDraft)
  const [hydratedDraftKey, setHydratedDraftKey] = useState<string | null>(null)
  const hydratedConversation = useRef<string | null>(null)
  const skipSessionDraft = useRef(false)
  useEffect(() => {
    const leavingConversation = !!attachmentsConversation && attachmentsConversation !== (conversationKey || null)
    attachmentsConversation = conversationKey || null
    hydratedConversation.current = conversationKey || null
    skipSessionDraft.current = true
    const state = useStore.getState()
    const restored = restoreDraft(draftKey ? state.sessionRuntimes[draftKey] : undefined, draftKey ? loadDraft(draftKey) : undefined)
    setValue(restored.text)
    setHydratedDraftKey(draftKey)
    setCursor(draftKey ? restored.text.length : null)
    if ((leavingConversation || restored.attachments.length) && restored.attachments !== state.attachments && (restored.attachments.length || state.attachments.length)) {
      useStore.setState({ attachments: restored.attachments })
    }
    if (draftKey && restored.attachments.length && !state.sessionRuntimes[draftKey]?.draftAttachments?.length) {
      useStore.setState((s) => ({ sessionRuntimes: writeDraftAttachments(s, draftKey, restored.attachments) }))
    }
  }, [conversationKey, draftKey])
  const draftReady = !!draftKey && hydratedDraftKey === draftKey && hydratedConversation.current === conversationKey
  // 组字期间只合并到持久化草稿；等上屏后再写编辑器，避免回放组字前的全文快照。
  const [deferredBlocks, setDeferredBlocks] = useState<Array<{ key: typeof draftKey; apply: (text: string) => string }>>([])
  const draftText = deferredBlocks.reduce((text, block) => block.key === draftKey ? block.apply(text) : text, value)
  const insertBlock = useCallback((apply: (text: string) => string): void => {
    if (composing) setDeferredBlocks((blocks) => [...blocks, { key: draftKey, apply }])
    else setValue(apply)
  }, [composing, draftKey])
  useEffect(() => {
    if (!deferredBlocks.length || (composing && deferredBlocks.every((block) => block.key === draftKey))) return
    setDeferredBlocks([])
    if (deferredBlocks.some((block) => block.key === draftKey)) setValue(draftText)
  }, [composing, deferredBlocks, draftKey, draftText])
  const pendingDraft = useRef<{ key: string; text: string; attachments: typeof storeAttachments } | null>(null)
  const flushDraft = useCallback((): void => {
    const pending = pendingDraft.current
    pendingDraft.current = null
    if (pending) saveDraft(pending.key, { text: pending.text, attachments: pending.attachments })
  }, [])
  useEffect(() => {
    if (!draftReady || editing) return undefined
    pendingDraft.current = { key: draftKey, text: draftText, attachments: storeAttachments }
    const timer = setTimeout(flushDraft, 250)
    return () => clearTimeout(timer)
  }, [draftReady, draftKey, draftText, storeAttachments, flushDraft, editing])
  useEffect(() => {
    window.addEventListener('pagehide', flushDraft)
    return () => {
      window.removeEventListener('pagehide', flushDraft)
      flushDraft()
    }
  }, [draftKey, flushDraft])
  useEffect(() => {
    if (skipSessionDraft.current) {
      skipSessionDraft.current = false
      return
    }
    if (draftReady && !editing) setSessionDraft(draftText, draftKey)
  }, [draftReady, draftKey, setSessionDraft, draftText, editing])

  useEffect(() => {
    const pending = useStore.getState().composerInsert
    if (pending === null) return
    useStore.getState().clearComposerInsert()
    insertBlock((draft) => appendBlock(draft, pending))
    armStrayEnter()
    requestAnimationFrame(() => editorRef.current?.focus({ preventScroll: true }))
  }, [composerInsert, armStrayEnter, insertBlock])

  useEffect(() => {
    if (editorInject === null || editorInject !== useStore.getState().editorInject) return
    useStore.getState().consumeEditorInject()
    insertBlock((draft) => (editorInject.mode === 'append' ? appendBlock(draft, editorInject.text) : editorInject.text))
    armStrayEnter()
    requestAnimationFrame(() => editorRef.current?.focus({ preventScroll: true }))
  }, [editorInject, armStrayEnter, insertBlock])

  useEffect(() => {
    if (queueRestore === null || queueRestore !== useStore.getState().queueRestore || (editing && editing.key !== draftKey)) return
    useStore.getState().consumeQueueRestore()
    if (editing) {
      const text = prependBlock(ordinaryDraft.current, queueRestore)
      ordinaryDraft.current = text
      if (draftKey) {
        setSessionDraft(text, draftKey)
        pendingDraft.current = { key: draftKey, text, attachments: editing.attachments }
        flushDraft()
      }
      return
    }
    insertBlock((draft) => prependBlock(draft, queueRestore))
    armStrayEnter()
    requestAnimationFrame(() => editorRef.current?.focus({ preventScroll: true }))
  }, [queueRestore, armStrayEnter, editing, draftKey, ordinaryDraft, setSessionDraft, flushDraft, insertBlock])

  const placeCursor = useCallback((position: number): void => {
    setCursor(position)
    requestAnimationFrame(() => {
      const editor = editorRef.current
      if (!editor) return
      editor.focus()
      editor.setSelection(position)
    })
  }, [])

  const insertAtom = useCallback(
    (range: TextSelection, spec: ComposerAtomSpec, trailing?: string) =>
      editorRef.current?.insertAtom(range, spec, trailing) ?? false,
    []
  )
  const caretInCode = useCallback(() => editorRef.current?.caretInCode() ?? false, [])
  const caretAfterMention = useCallback(() => editorRef.current?.caretAfterMention() ?? false, [])
  const editorComposing = useCallback(() => editorRef.current?.isComposing() ?? false, [])

  const completion = useCompletion({
    value,
    cursor,
    setValue,
    placeCursor,
    insertAtom,
    caretInCode,
    caretAfterMention,
    isComposing: editorComposing,
    composing
  })

  const chipContext = useMemo(
    () => ({
      commands: commands.map((command) => command.name),
      mentions: attachments.files.map((item) => item.path).filter((path): path is string => !!path),
      imagePrefix: prefix,
      imageCount: attachments.images.length
    }),
    [attachments.files, attachments.images.length, commands, prefix]
  )

  const mode = composerMode(value)
  const questionTitle = useComposerQuestionTitle()
  const answering = editing ? null : questionTitle
  const answerPage = useComposerFormPage()
  const answerHasText = answering !== null && hasComposerText(value)
  useEffect(() => {
    if (answering !== null) noteComposerText(answerHasText)
  }, [answering, answerHasText])
  const suggestionStatus = useStore((s) => s.statuses[PROMPT_SUGGESTION_STATUS_KEY])
  const suggestionsEnabled = useStore((s) => s.settings?.promptSuggestions !== false)
  const [dismissedSuggestion, setDismissedSuggestion] = useState<string | null>(null)
  useEffect(() => {
    if (!suggestionStatus) setDismissedSuggestion(null)
  }, [suggestionStatus])
  const lastUser = useStore((s) => s.statuses[PROMPT_SUGGESTION_STATUS_KEY] ? s.messages.findLast((m) => m.role === 'user')?.text : undefined)
  const pairBlocked = useStore((s) => !!(s.peekedSessionId || s.approvals.length || s.approvalReviews.length || s.uiRequests.length))
  const latest = useStore((s) => s.statuses[PROMPT_SUGGESTION_STATUS_KEY]?.startsWith('pair:') ? s.messages.findLast(m => m.role === 'user' || m.role === 'assistant') : undefined)
  const visible = visibleSuggestion({
    suggestion: suggestionStatus,
    lastUser,
    dismissed: dismissedSuggestion,
    enabled: suggestionsEnabled && !antigravity,
    running: roundRunning || submitAdapter.isSendBusy,
    answering: answering !== null,
    value,
    attachmentCount: attachments.count,
    composing
  })
  const pair = useMemo(() => !editing && !pairBlocked && latest?.role === 'assistant' ? replyPair(visible ?? undefined, latest.text) : null, [editing, pairBlocked, latest, visible])
  const suggestion = visible?.startsWith('pair:') ? null : visible
  const suggestionRef = useRef(suggestion)
  suggestionRef.current = suggestion
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const text = suggestionRef.current
      const target = event.target instanceof Element ? event.target : null
      if (!text || rootRef.current?.contains(target) || !takesOutsideTab(event, target)) return
      event.preventDefault()
      setValue(text)
      requestAnimationFrame(() => {
        const editor = editorRef.current
        if (!editor) return
        editor.focus({ preventScroll: true })
        editor.setSelection(text.length)
      })
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])
  const answerHint = (): string => {
    const req = composerQuestion()
    const { kind, picks } = answerPage
    if (kind === 'multi') return picks ? t('q.bridgeMultiPicked', { n: picks }) : t('q.bridgeMulti')
    if (kind === 'choice' || req?.options?.length) return t('q.bridgeSelect')
    if (kind === 'number' || kind === 'range' || kind === 'date') return t('q.bridgeValue')
    return t('composer.phAnswerPlain')
  }
  const placeholder = editing ? t('queue.editTip') : answering !== null ? answerHint()
    : escArmed && roundRunning ? t('composer.phEscArmed') : mode === 'bash' ? t('composer.phBash')
    : roundRunning || submitAdapter.isSendBusy ? t('composer.phRunning') : t(composerPlaceholderKey({ bash: false, session: !!sessionId, firstRun: false }))
  const slashMode =
    completion.slashQuery !== null &&
    (completion.slashMatches.length > 0 || (completion.atQuery === null && completion.slashStatus !== 'idle'))
  const menuItems: ComposerCommandItem[] = !completion.open
    ? []
    : slashMode
      ? completion.slashMatches.map((command) => ({
          id: `slash:${command.name}`,
          type: 'slash-command' as const,
          command,
          label: `/${command.name}`,
          description: firstClause(command.description),
          sourceLabel: slashGroupLabel(t, slashGroupOf(command))
        }))
      : [
          ...(completion.atComputer
            ? [{ id: 'computer', type: 'path' as const, path: COMPUTER_MENTION, label: `@${COMPUTER_MENTION}`, description: t('composer.atComputer'), icon: 'computer' as const }]
            : []),
          ...completion.atSsh.map((target) => ({
            id: `ssh:${target.alias}`,
            type: 'path' as const,
            path: target.alias,
            label: `@${target.nickname || target.alias}`,
            description: target.nickname ? `${target.computer} · @${target.alias}` : target.computer,
            icon: 'ssh' as const
          })),
          ...completion.atImages.map((option) => ({
            id: `image:${option.n}`,
            type: 'image' as const,
            label: option.label,
            name: option.attachment.name,
            preview: option.attachment.preview.startsWith('data:')
              ? option.attachment.preview
              : `data:${option.attachment.mimeType};base64,${option.attachment.preview}`
          })),
          ...completion.atMatches.map((path) => ({
            id: `path:${path}`,
            type: 'path' as const,
            path,
            label: baseName(path),
            description: dirName(path)
          })),
          ...completion.atKindRefs.map((ref) => ({
            id: ref.id,
            type: 'path' as const,
            path: ref.insertValue,
            label: ref.label,
            description: ref.description
          }))
        ]

  const selectMenuItem = (item: ComposerCommandItem): void => {
    if (item.type === 'slash-command') completion.completeSlash(item.command)
    else if (item.type === 'image') {
      const option = completion.atImages.find((entry) => entry.n === Number(item.id.slice('image:'.length)))
      if (option) completion.completeImage(option)
    } else {
      const ref = completion.atKindRefs.find((entry) => entry.id === item.id)
      if (ref) completion.completeRef(ref)
      else completion.completeAt(item.path)
    }
  }

  const submitMessage = editing ? queueEditor.save : submitAdapter.submit

  const recallHistory = (event: ComposerKeyEvent): boolean => {
    const arrow = event.key === 'ArrowUp' || event.key === 'ArrowDown'
    if (!arrow && historyRef.current.index === null) return false
    if (arrow && (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey)) return false
    if (isComposingKey(event)) return false
    const empty = editorRef.current?.isEmpty() ?? value === ''
    if (arrow && event.key === 'ArrowUp' && empty && !completion.open && historyRef.current.index === null) {
      const state = useStore.getState()
      const target = queueRecallTarget({ followUp: state.queue.followUp, pending: pendingSendsForView(state) })
      if (target) {
        if (target.kind === 'pending') state.restoreSend(target.id)
        else void state.removeQueued(target.id)
        event.preventDefault()
        return true
      }
    }
    const selection = editorRef.current?.getSelection()
    const step = promptHistoryStep(historyRef.current, {
      resetKey: historyKey,
      key: event.key,
      composing: false,
      empty,
      caretAtStart: !selection || selection.start === 0,
      caretAtEnd: !selection || selection.end === value.length,
      text: value,
      prompts: humanPrompts(useStore.getState().messages)
    })
    const previousNav = historyRef.current.nav
    historyRef.current = step.state
    if (step.state.nav !== previousNav) setHistoryNav(step.state.nav)
    if (step.action === 'swallow') {
      event.preventDefault()
      return true
    }
    if (!arrow) return false
    if (step.action === 'recall' || step.action === 'restore') {
      event.preventDefault()
      const text = step.text ?? ''
      if (text === value) placeCursor(text.length)
      else setValue(text)
      return true
    }
    return false
  }

  const onKeyDown = (event: ComposerKeyEvent): void => {
    if (event.defaultPrevented || isComposingKey(event)) return
    const sends = plainEnterSends(roundRunning, sendKey)
    if (compositionGuard.current.shouldBlockEnter(event, Date.now(), sends)) {
      event.preventDefault()
      return
    }
    if (
      swallowStrayEnter({
        event,
        until: strayEnterUntil.current,
        now: Date.now(),
        plainEnterSends: sends
      })
    ) {
      event.preventDefault()
      return
    }
    const suggestionAction = suggestion ? suggestionKeyAction(event, sendKey) : null
    if (suggestion && suggestionAction) {
      event.preventDefault()
      if (suggestionAction === 'dismiss') setDismissedSuggestion(suggestion)
      else setValue(suggestion)
      return
    }
    const completionHandled = completion.handleKey(event)
    if (!completionHandled && editing && event.key === 'Escape') {
      event.preventDefault()
      if (!queueEditor.saving) queueEditor.cancel()
      return
    }
    if (!completionHandled && !editing && recallHistory(event)) return
    const plan = planComposerKey({
      event,
      completionHandled,
      running: roundRunning,
      compacting,
      sendKey,
      hasText: hasComposerText(value),
      hasAttachments: attachments.count > 0,
      lastEsc: lastEsc.current,
      now: Date.now()
    })
    if (plan.preventDefault) event.preventDefault()
    lastEsc.current = plan.lastEsc
    if (plan.action === 'armAbort') armEscAbort(true, ESC_ARM_WINDOW_MS)
    else if (escArmed) armEscAbort(false)
    if (plan.action === 'steer') void submitMessage('steer')
    else if (plan.action === 'followUp') void submitMessage('followUp')
    else if (plan.action === 'abort') void abort()
  }

  const appendVoiceText = useCallback((text: string): void => {
    const spoken = text.trim()
    if (!spoken) return
    setValue((draft) => (/[A-Za-z0-9]$/.test(draft) && /^[A-Za-z0-9]/.test(spoken) ? `${draft} ${spoken}` : `${draft}${spoken}`))
  }, [])

  const onPaste = (event: ComposerPasteEvent): string | void => {
    const copied = parseMessageClipboard(event.clipboardData.getData('text/html'))
    if (copied) {
      const text = attachMessageImages(copied, event.clipboardData.getData('text/plain'))
      if (!text || attachPastedText(text)) event.preventDefault()
      return text
    }
    const files = [...event.clipboardData.items]
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter((file): file is File => !!file)
    if (files.length === 0) {
      if (attachPastedText(event.clipboardData.getData('text/plain'))) event.preventDefault()
      return
    }
    event.preventDefault()
    attachments.addFiles(files)
  }

  const historyStatus = historyNav
    ? `${t('composer.historyStatus', { n: historyNav.index, total: historyNav.total })}${
        historyNav.hasDraft ? ` · ${t('composer.historyDraftHint')}` : ''
      }`
    : ''

  const menuLayer =
    completion.open && menuAnchor ? (
      <ComposerCommandMenuLayer anchor={menuAnchor}>
        <ComposerCommandMenu
          listId="composer-command-menu"
          items={menuItems}
          isLoading={slashMode ? completion.slashStatus === 'loading' : completion.atLoading}
          triggerKind={slashMode ? 'slash-command' : 'path'}
          activeItemId={menuItems[completion.index]?.id ?? null}
          total={menuItems.length}
          error={
            slashMode
              ? completion.slashStatus === 'error'
                ? 'slash'
                : null
              : completion.atError
                ? completion.atStatus === 'permission'
                  ? 'permission'
                  : 'path'
                : null
          }
          onRetry={slashMode ? completion.retrySlash : undefined}
          onSelect={selectMenuItem}
        />
      </ComposerCommandMenuLayer>
    ) : null

  const editor = (
    <div className="composer-v3__editor-row" data-composer-editor-row="true">
      {mode === 'bash' ? (
        <ShellModeTag onExit={() => setValue((draft) => draft.replace(/^!{1,2}/, ''))} />
      ) : mode ? (
        <Badge className="composer-v3__mode" data-mode={mode} data-testid="composer-mode">
          {t('composer.cmdMode')}
        </Badge>
      ) : null}
      <div className="composer-v3__editor">
        {historyNav ? (
          <div
            className="composer-v3__history"
            role="status"
            aria-live="polite"
            data-testid="composer-history-status"
          >
            {historyStatus}
          </div>
        ) : null}
        <ComposerEditor
          ref={editorRef}
          value={value}
          cursor={cursor}
          placeholder={placeholder}
          suggestion={!!suggestion}
          ariaLabel={t('composer.inputLabel')}
          expanded={completion.open}
          chipContext={chipContext}
          activeOptionId={
            completion.open && menuItems[completion.index]
              ? composerSuggestionOptionId('composer-command-menu', menuItems[completion.index].id)
              : undefined
          }
          data-testid="composer-input"
          onChange={(change: ComposerEditorChange) => {
            setValue(change.text)
            setCursor(change.cursor)
          }}
          onCursorChange={setCursor}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onCompositionChange={(active: boolean) => {
            if (active) compositionGuard.current.markCompositionStart()
            else compositionGuard.current.markCompositionEnd(Date.now())
            setComposing(active)
          }}
        />
        {suggestion ? (
          <div className="composer-suggestion" aria-hidden="true" data-testid="composer-suggestion">
            {suggestion}
            <span className="composer-suggestion__keys">
              <Kbd>Tab</Kbd>
              <KbdGroup keys={sendKey === 'ctrlEnter' ? ['Ctrl', 'Enter'] : ['Enter']} />
            </span>
          </div>
        ) : null}
      </div>
    </div>
  )

  const mediaRow = (
    <AttachmentMediaRow
      images={images}
      refLabel={labelFor}
      onExpandImage={setPreviewId}
      onRemoveImage={removeImage}
    />
  )
  const fileList = (
    <AttachmentFileList
      files={files}
      onPreviewFile={previewFile}
      onRemoveFile={removeAttachment}
    />
  )

  return (
    <div className="composer-v3" data-answering={answering !== null || undefined} data-queue-editing={!!editing || undefined} ref={rootRef} data-testid="composer-v3" data-session-quote-drop data-quote-label={t('composer.quoteDrop')}>
      {pair && <SuggestedReplies pair={pair} onChoose={async (text, edit) => {
        const state = useStore.getState()
        if (state.session?.sessionId !== sessionId || state.statuses[PROMPT_SUGGESTION_STATUS_KEY] !== visible || state.peekedSessionId) return
        if (edit) {
          setValue(draft => appendBlock(draft, text))
          requestAnimationFrame(() => editorRef.current?.focus({ preventScroll: true }))
        } else if (await state.send(text)) setDismissedSuggestion(visible)
      }} />}
      <PendingModelChange />
      <ComposerFrame
        editor={editor}
        menuLayer={menuLayer}
        banners={
          <>
            <AskDock />
            <ComputerGrantBar value={value} />
            <PlanCard />
            <QueueControl editingId={editing?.id} onEdit={queueEditor.start} />
            {stash.isOpen ? (
              <ComposerStashMenuV3
                entries={stash.entries}
                onRestore={stash.restore}
                onDelete={stash.remove}
                onClose={stash.close}
                scopeRef={rootRef}
              />
            ) : null}
          </>
        }
        attachments={
          <>
            {mediaRow}
            {fileList}
          </>
        }
        notice={notice ? <ComposerNotice message={notice.message} tone={notice.tone} slot="image-ref" /> : null}
        footerLeading={
          <>
            <AttachButton onFiles={attachments.addFiles} />
            <VoiceButton onText={appendVoiceText} scope={draftKey || undefined} />
          </>
        }
        controls={<ComposerModelControls />}
        primaryActions={
          <>
            <ComposerContextMeter />
            {/* 有问题等回答时，回车提交的是回答而不是插话：发送键换成「提交回答」，停止键留在原位 */}
            <ButtonSlot>{editing ? (
              <>
                <button type="button" className="t3-answer t3-edit-cancel" data-testid="queue-edit-cancel" disabled={queueEditor.saving} onClick={queueEditor.cancel}>{t('queue.editCancel')}</button>
                <button type="button" className="t3-answer" data-testid="queue-edit-save" disabled={queueEditor.saving || !submitAdapter.hasSendableContent} onClick={() => void queueEditor.save()}>{t('queue.editSave')}</button>
              </>
            ) : answering !== null ? (
              <button
                type="button"
                className="t3-answer"
                data-testid="composer-answer-submit"
                onPointerDown={(event) => event.preventDefault()}
                disabled={submitAdapter.isSendBusy || !(submitAdapter.hasSendableContent || answerPage.ready)}
                onClick={() => void submitMessage('steer')}
              >
                {t(answerPage.last ? 'q.submit' : 'q.next')}
              </button>
            ) : null}</ButtonSlot>
            <ButtonSlot>{(editing || answering !== null) && !submitAdapter.canInterrupt ? null : (
              <ComposerPrimaryActions
                isRunning={submitAdapter.isRunning}
                canInterrupt={submitAdapter.canInterrupt}
                isSendBusy={submitAdapter.isSendBusy}
                sendDisabledReason={submitAdapter.sendDisabledReason}
                hasSendableContent={!editing && answering === null && submitAdapter.hasSendableContent}
                preserveComposerFocusOnPointerDown
                onSubmitMessage={submitMessage}
                onInterrupt={submitAdapter.interrupt}
                canResume={!editing && answering === null && submitAdapter.canResume}
                onResume={submitAdapter.resume}
              />
            )}</ButtonSlot>
          </>
        }
        edgeHandles={
          <>
            <ComposerWidthHandles />
            <ComposerHeightHandle />
          </>
        }
        stash={stashFrame}
        dropActive={dropZone !== null && !dropZone.dropped}
      />
      <FileDropOverlay state={dropZone} />
      <ImageViewer
        isOpen={!!preview}
        src={preview ? preview.previewUrl : null}
        alt={preview?.name}
        caption={preview ? preview.name : undefined}
        gallery={preview ? images.flatMap((item) => item.previewUrl ? [{ src: item.previewUrl, alt: item.name }] : []) : undefined}
        onOpenChange={(open) => {
          if (!open) setPreviewId(null)
        }}
      />
    </div>
  )
}
