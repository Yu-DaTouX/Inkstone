import { useCallback, useEffect, useRef, useState } from 'react'
import type { Attachment } from '../../../../shared/ipc'
import { useI18n, useT } from '../../i18n'
import { useStore } from '../../state/store'
import { currentThinkingLevels } from '../../state/store'
import { composerSubmitIdentity } from '../../state/composer-recovery'
import { composerStoreActions } from '../../lib/composer-store-send'
import { submitComposerInput } from '../../lib/composer-submit'
import { attachmentsAfterSubmit, runLocalCommandGuarded } from '../../lib/v3-submit-ownership'
import { holdsSendDuringCompaction, roundRunningOf, viewRunnerRunning } from '../../features/composer/composer-keys'
import { composerLocalCommand, hasPrivateShellPrefix } from '../../features/composer/composer-layout'
import { hasComposerText } from '../../features/composer/composer-text'
import { fileReferencePath } from '../../features/composer/file-refs'
import { imageRefPrefix, withImageLegend } from '../../features/composer/image-refs'
import { loadDraft, saveDraft } from '../../features/composer/draft-store'
import { materializeWorktreeIntent, setWorktreeIntent, type WorktreeOutcome } from '../../features/composer/worktree-intent'
import { answerComposerForm, composerQuestion, setComposerTextPort } from '../../features/session/question-composer'
import { useGoalBanner } from '../../features/session/goal-banner-store'
import { useNoUsableModel } from './composer-no-model'

export type ComposerSubmitMode = 'steer' | 'followUp'

export function composerPayload(raw: string, attachments: readonly Attachment[], lang: string, t: ReturnType<typeof useT>) {
  const images = attachments.filter((a) => a.kind !== 'file').map(({ data, mimeType }) => ({ data, mimeType }))
  const fileRefs = attachments.filter((a) => a.kind === 'file' && a.path)
  const body = withImageLegend(raw, images.length, imageRefPrefix(lang))
  const outgoing = fileRefs.length
    ? `${body ? `${body}\n\n` : ''}${t('composer.fileRefs', { list: fileRefs.map((a) => `- ${fileReferencePath(a)}`).join('\n') })}`
    : body
  return { outgoing, images }
}

export interface ComposerSubmitPorts {
  readonly value: string
  readonly clearText: () => void
  readonly restoreText: (text: string) => void
  readonly focusComposer: () => void
}

export interface ComposerSubmitAdapter {
  readonly isRunning: boolean
  readonly canInterrupt: boolean
  readonly isSendBusy: boolean
  readonly hasSendableContent: boolean
  readonly sendDisabledReason: string | null
  submit: (mode: ComposerSubmitMode) => Promise<void>
  interrupt: () => void
}

function runtimeKeyOf(s: {
  peekedSessionId: string | null
  session: { sessionId?: string } | null
  runners: { runId?: string; id: string; sessionId?: string }[]
  activeRunnerId: string | null
}): string {
  if (s.peekedSessionId) return s.peekedSessionId
  const runner = s.runners.find((item) => (item.runId ?? item.id) === s.activeRunnerId)
  const sid = s.session?.sessionId ?? runner?.sessionId
  return sid || (s.activeRunnerId ? `run:${s.activeRunnerId}` : '')
}

export function useComposerSubmitAdapter(ports: ComposerSubmitPorts): ComposerSubmitAdapter {
  const t = useT()
  const { lang } = useI18n()
  const portsRef = useRef(ports)
  portsRef.current = ports
  useEffect(() => {
    return setComposerTextPort({ read: () => portsRef.current.value, clear: () => portsRef.current.clearText(), write: (text) => portsRef.current.restoreText(text) })
  }, [])
  const submittingRef = useRef(false)
  const [busy, setBusy] = useState(false)

  const roundRunning = useStore((s) =>
    roundRunningOf({
      runnerRunning: viewRunnerRunning(s),
      isStreaming: s.session?.isStreaming,
      isCompacting: s.session?.isCompacting
    })
  )
  const compacting = useStore((s) => !!s.session?.isCompacting)
  const model = useStore((s) => s.session?.model)
  const antigravity = model?.provider === 'antigravity'
  const antigravityNoImage = antigravity && Array.isArray(model?.input) && !model.input.includes('image')
  const attachmentCount = useStore((s) => s.attachments.length)
  const hasImages = useStore((s) => s.attachments.some((attachment) => attachment.kind !== 'file'))
  const send = useStore((s) => s.send)
  const noModel = useNoUsableModel()

  const restoreAttachments = useCallback((saved: Attachment[]): void => {
    useStore.setState((state) => ({
      attachments: [
        ...saved,
        ...state.attachments.filter((item) => !saved.some((kept) => kept.id === item.id))
      ]
    }))
  }, [])

  const runCommandPath = useCallback(async (text: string): Promise<void> => {
    const state = useStore.getState()
    // 激活会话期间用户可能已修改草稿，不能把新内容当成刚提交的命令执行或发送。
    if (portsRef.current.value !== text) {
      state.notify('info', t('composer.localCommandBlocked'))
      return
    }
    await submitComposerInput({
      text,
      attachments: state.attachments,
      commands: state.commands,
      models: state.models,
      t,
      session: state.session,
      thinkingLevels: currentThinkingLevels(state),
      roundRunning,
      isCompacting: compacting,
      actions: composerStoreActions(),
      clearText: () => portsRef.current.clearText(),
      clearAll: () => {
        portsRef.current.clearText()
        useStore.getState().clearAttachments()
      },
      restoreText: (raw) => portsRef.current.restoreText(raw),
      restoreAttachments,
      readAttachments: () => useStore.getState().attachments,
      send,
      holdSend: (outgoing, images) => useStore.getState().holdSend(outgoing, images),
      focusComposer: () => portsRef.current.focusComposer()
    })
  }, [t, roundRunning, compacting, restoreAttachments, send])

  const submit = useCallback(
    async (mode: ComposerSubmitMode): Promise<void> => {
      const value = portsRef.current.value
      const raw = value.trim()
      const attachments = useStore.getState().attachments
      if (!raw && attachments.length === 0) {
        // 只勾了选项、输入框没写字：照样提交卡片上的勾选
        const question = composerQuestion()
        if (question?.form?.length) answerComposerForm(question.id, '')
        return
      }
      if (antigravityNoImage && !hasPrivateShellPrefix(value) && attachments.some((attachment) => attachment.kind !== 'file')) return
      if (submittingRef.current) return
      submittingRef.current = true
      setBusy(true)
      let identity = composerSubmitIdentity(useStore.getState())
      let cleared = false
      try {
        if (composerLocalCommand(value, useStore.getState().commands)) {
          await runLocalCommandGuarded({
            raw: value,
            ensureActivated: () => useStore.getState().ensureActivated(),
            run: () => runCommandPath(value),
            notifyBlocked: () => useStore.getState().notify('error', t('composer.localCommandBlocked'))
          })
          return
        }
        if (noModel) {
          useStore.getState().notify('info', t('composer.noModel'))
          return
        }
        const sentIds = attachments.map((a) => a.id)
        const { outgoing, images } = composerPayload(raw, attachments, lang, t)
        const originKey = identity.draftKey
        const moved: WorktreeOutcome = roundRunning ? { kind: 'none' } : await materializeWorktreeIntent({
          text: outgoing,
          images: images.length ? images : undefined,
          onStart: () => {
            portsRef.current.clearText()
            useStore.getState().dropSentAttachments(sentIds, originKey ? [originKey] : [])
            cleared = true
          }
        })
        if (moved.kind === 'failed') {
          if (cleared && !moved.restored) useStore.getState().recoverComposerInput({ identity, text: value, attachments })
          cleared = false
          return
        }
        const worktree = moved.kind === 'created' ? moved : null
        if (worktree) {
          identity = worktree.identity
          useGoalBanner.getState().movePending(worktree.origin, worktree.identity)
        }
        const detached = !!worktree && !worktree.shown()
        const sentFrom = worktree ? worktree.identity.draftKey : runtimeKeyOf(useStore.getState())
        if (worktree) {
          if (!detached) portsRef.current.clearText()
          useStore.getState().dropSentAttachments(sentIds, [worktree.origin.draftKey, sentFrom])
          cleared = true
          const sending = send(outgoing, images.length ? images : undefined, undefined, { identity: worktree.identity, expected: worktree.expected, attachments })
          worktree.handoff()
          const ok = await sending
          if (!ok) {
            if (worktree.shown()) useStore.getState().recoverComposerInput({ identity: worktree.identity, text: value, attachments })
            else {
              useStore.getState().recoverComposerInput({ identity: worktree.origin, text: value, attachments })
              if (worktree.originRunId) setWorktreeIntent(worktree.originRunId)
            }
          }
          return
        }
        const question = composerQuestion()
        if (question) {
          const stashed = images.length ? await window.yan.stashImages(images).catch(() => []) : []
          if (images.length && stashed.length !== images.length) {
            useStore.getState().notify('error', t('state.error.sendFailed'))
            return
          }
          const answer = stashed.length
            ? `${outgoing ? `${outgoing}\n\n` : ''}${t('composer.answerImages', { list: stashed.map((path) => `- ${path}`).join('\n') })}`
            : outgoing
          if (question.form?.length) {
            if (!answerComposerForm(question.id, answer)) return
          } else if (!(await useStore.getState().answerUi({ id: question.id, value: answer }))) return
          portsRef.current.clearText()
          useStore.getState().dropSentAttachments(sentIds, sentFrom ? [sentFrom] : [])
          cleared = true
          return
        }
        const held = holdsSendDuringCompaction(useStore.getState().session)
        if (held) useStore.getState().holdSend(outgoing, images.length ? images : undefined)
        const sending = held
          ? Promise.resolve(true)
          : roundRunning
            ? send(outgoing, images.length ? images : undefined, mode)
            : send(outgoing, images.length ? images : undefined)
        portsRef.current.clearText()
        useStore.getState().dropSentAttachments(sentIds, sentFrom ? [sentFrom] : [])
        cleared = true
        const ok = await sending
        if (ok) {
          const saved = sentFrom ? loadDraft(sentFrom) : undefined
          if (saved) {
            saveDraft(sentFrom, {
              text: saved.text,
              attachments: attachmentsAfterSubmit(saved.attachments, sentIds)
            })
          }
        } else {
          useStore.getState().recoverComposerInput({ identity, text: value, attachments })
        }
      } catch (error) {
        if (cleared) useStore.getState().recoverComposerInput({ identity, text: value, attachments })
        useStore
          .getState()
          .notify(
            'error',
            error instanceof Error && error.message ? error.message : t('state.error.sendFailed')
          )
      } finally {
        submittingRef.current = false
        setBusy(false)
      }
    },
    [t, lang, antigravityNoImage, noModel, roundRunning, hasImages, runCommandPath, send]
  )

  const interrupt = useCallback((): void => {
    void useStore.getState().abort()
  }, [])

  const modelDisabledReason = noModel
    ? t('composer.noModel')
    : antigravityNoImage && hasImages
      ? lang === 'en-US' ? 'Remove images to send with Antigravity' : '移除图片后可用 Antigravity 发送'
      : null

  return {
    isRunning: roundRunning,
    canInterrupt: roundRunning,
    isSendBusy: busy,
    hasSendableContent: hasComposerText(ports.value) || attachmentCount > 0,
    sendDisabledReason: hasPrivateShellPrefix(ports.value) ? null : modelDisabledReason,
    submit,
    interrupt
  }
}
