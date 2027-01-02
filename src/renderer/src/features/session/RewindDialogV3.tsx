import { joinList } from '../../../../shared/ui-lang'
import { useEffect, useRef, useState, type JSX } from 'react'
import type { CheckpointKept, CheckpointPreview, CheckpointRestoreResult, TurnUndoScope } from '../../../../shared/checkpoints'
import { useI18n } from '../../i18n'
import { defineLabels } from '../../i18n/define-labels'
import { useStore } from '../../state/store'
import { loadMessageImages } from '../../state/message-images'
import { forkAt } from '../../lib/fork'
import { Badge, Notice, Spinner, type BadgeTone } from '../../ui'
import { Button } from '../../ui-coss/button'
import { FormDialog, FormDialogBody, FormDialogFooter } from '../../ui-coss/form-dialogs'
import { Icon } from './Icon'
import { moveConversationBefore, prepareConversationRewind, returnConversationTo, returnTextToComposer, type ConversationRewind } from './rewind-actions'
import './rewind-dialog.css'

const CHANGE_TONE: Record<'A' | 'D' | 'M', BadgeTone> = { A: 'fail', D: 'ok', M: 'stall' }

const KEPT_REASON = {
  changed: 'rewind.keptChanged',
  later: 'rewind.keptLater',
  other: 'rewind.keptOther',
  unclear: 'rewind.keptUnclear',
  unsaved: 'rewind.keptUnsaved',
  link: 'rewind.keptLink',
  failed: 'rewind.keptFailed'
} as const satisfies Record<CheckpointKept['reason'], string>

type Phase = 'loading' | 'ready' | 'working' | 'done' | 'undone' | 'failed'
type Mode = 'both' | 'chat' | 'files' | 'fork'

const [ZH, EN] = defineLabels({
  chatOnly: ['只回退对话，文件不变', 'Rewind only the chat. Files stay unchanged.'],
  previewFailed: ['无法比较文件，不能同时回退对话和文件。', 'Could not compare files. Chat and files cannot be rewound together.'],
  recoverFiles: ['文件已变动，可以单独恢复回退前的文件。', 'Files changed. You can restore the previous files separately.'],
  filesRecovered: ['已恢复回退前的文件，未确认对话位置。', 'Previous files restored. The chat position is unconfirmed.']
})

interface Outcome {
  undoId?: string
  conversation?: ConversationRewind
  navigationFailed?: boolean
}

function failure(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function restoreFiles(recordId: string, turn: TurnUndoScope | undefined): Promise<CheckpointRestoreResult> {
  return window.yan.checkpoints.restore(recordId, turn).catch((error: unknown) => ({ ok: false, error: failure(error), restored: 0 }))
}

// 「回到这里」：以前的编辑、回退代码、分支三个按钮合成一个，在这里选对话和文件怎么回去。
// 「本轮改动」卡片上的「撤销」也走这里，只撤那一轮的文件
export function RewindDialogV3({ ownerKey, active }: { ownerKey: string; active: boolean }): JSX.Element | null {
  const { t, lang } = useI18n()
  const labels = lang === 'en-US' ? EN : ZH
  const rewind = useStore((s) => s.rewind)
  const close = useStore((s) => s.closeRewind)
  const [phase, setPhase] = useState<Phase>('loading')
  const [mode, setMode] = useState<Mode | null>(null)
  const [preview, setPreview] = useState<CheckpointPreview | null>(null)
  const [outcome, setOutcome] = useState<Outcome>({})
  const [message, setMessage] = useState('')
  const [kept, setKept] = useState<CheckpointKept[]>([])
  const recordId = rewind?.recordId ?? null
  const entryId = rewind?.entryId ?? null

  const openedFor = useRef<string | null>(null)
  const generation = useRef(0)

  useEffect(() => {
    if (!rewind) {
      openedFor.current = null
      return
    }
    if (openedFor.current === null) {
      openedFor.current = ownerKey
    } else if (openedFor.current !== ownerKey) {
      close()
      return
    }
    if (!active) close()
  }, [rewind, ownerKey, active, close])

  useEffect(() => {
    const gen = ++generation.current
    if (!rewind) return undefined
    const invalidate = (): void => { generation.current++ }
    setMode(rewind.entryId ? (rewind.recordId ? 'both' : 'chat') : 'files')
    setPreview(null)
    setOutcome({})
    setMessage('')
    setKept([])
    if (!rewind.recordId) {
      setPhase('ready')
      return invalidate
    }
    setPhase('loading')
    const unreadable = (error: string): void => {
      setPreview({ ok: false, error, changes: [], total: 0 })
      setMessage(error)
      setMode((selected) => selected === 'fork' ? selected : null)
      setPhase(rewind.entryId ? 'ready' : 'failed')
    }
    void window.yan.checkpoints.preview(rewind.recordId, rewind.turn).then((result) => {
      if (generation.current !== gen) return
      if (!result.ok || !Number.isSafeInteger(result.total) || result.total < 0 || !Array.isArray(result.changes)) return unreadable(result.error ?? '')
      setPreview(result)
      setKept(result.kept ?? [])
      setPhase('ready')
    }).catch((error: unknown) => {
      if (generation.current !== gen) return
      unreadable(failure(error))
    })
    return invalidate
  }, [rewind])

  if (!rewind) return null

  const filesToRestore = !!recordId && !!preview?.ok && preview.total > 0
  const previewFailed = !!recordId && preview?.ok === false
  const canRun = phase === 'ready' && (mode === 'files' ? filesToRestore : !!entryId && (
    mode === 'fork' || (mode === 'chat' && (!recordId || previewFailed)) || (mode === 'both' && !!recordId && !!preview?.ok)
  ))

  const run = async (): Promise<void> => {
    if (!canRun) return
    const gen = generation.current
    setPhase('working')
    setMessage('')
    if (mode === 'fork') {
      if (!entryId) return
      close()
      void forkAt(entryId, rewind.composerImages)
      return
    }
    let conversation: ConversationRewind | undefined
    if (mode !== 'files' && entryId) {
      const prepared = await prepareConversationRewind(entryId).catch((error: unknown) => ({ ok: false as const, error: failure(error) }))
      if (generation.current !== gen) return
      if (!prepared.ok) {
        setMessage(t('rewind.failed', { error: prepared.error }))
        setPhase('failed')
        return
      }
      conversation = prepared.plan
    }
    let undoId: string | undefined
    let restored = 0
    if ((mode === 'files' || mode === 'both') && filesToRestore && recordId) {
      const result = await restoreFiles(recordId, rewind.turn)
      if (generation.current !== gen) return
      // 安全检查可能在存档之后、改文件之前拒绝
      undoId = result.ok || result.mayHaveChanged === true ? result.undoId : undefined
      if (!result.ok) {
        setOutcome({ undoId })
        setMessage(t('rewind.failed', { error: result.error ?? '' }))
        setPhase('failed')
        return
      }
      restored = result.restored
      setKept(result.kept ?? [])
    }
    if (!conversation) {
      setOutcome({ undoId })
      setMessage(t(rewind.turn ? 'rewind.turnDone' : 'rewind.done', { n: restored }))
      setPhase('done')
      return
    }
    const images = rewind.composerImages?.length ? await loadMessageImages(rewind.composerImages) : []
    if (generation.current !== gen) return
    const moved = await moveConversationBefore(conversation).catch((error: unknown) => ({ ok: false as const, error: failure(error) }))
    if (generation.current !== gen) return
    if (!moved.ok) {
      setOutcome({ undoId, navigationFailed: true })
      setMessage(t('rewind.failed', { error: moved.error ?? '' }))
      setPhase('failed')
      return
    }
    returnTextToComposer(rewind.composerText, images)
    setOutcome({ undoId, conversation })
    setMessage(mode === 'both' ? t('rewind.doneBoth', { n: restored }) : t('rewind.doneChat'))
    setPhase('done')
  }

  const undo = async (filesOnly = false): Promise<void> => {
    const gen = generation.current
    setPhase('working')
    if (outcome.conversation && !filesOnly) {
      const back = await returnConversationTo(outcome.conversation).catch((error: unknown) => ({ ok: false, error: failure(error) }))
      if (generation.current !== gen) return
      if (!back.ok) {
        setMessage(t('rewind.failed', { error: back.error ?? '' }))
        setPhase('failed')
        return
      }
      setOutcome({ undoId: outcome.undoId })
    }
    let left: CheckpointKept[] = []
    let putBack = 0
    if (outcome.undoId) {
      const result: CheckpointRestoreResult = await window.yan.checkpoints.undo(outcome.undoId).catch((error: unknown) => ({ ok: false, error: failure(error), restored: 0 }))
      if (generation.current !== gen) return
      if (!result.ok) {
        setMessage(t('rewind.failed', { error: result.error ?? '' }))
        setPhase('failed')
        return
      }
      left = result.kept ?? []
      putBack = result.restored
    }
    setKept(left)
    setOutcome(filesOnly ? { conversation: outcome.conversation } : {})
    // 有文件没放回去时不能说「和之前一样」
    const partly = rewind.turn ? (putBack ? 'rewind.turnUndonePart' : 'rewind.turnUndoneNone') : 'rewind.undonePart'
    if (filesOnly || outcome.navigationFailed) setMessage(filesOnly && left.length ? `${labels.filesRecovered} ${t('rewind.wasKept', { n: left.length })}` : labels.filesRecovered)
    else setMessage(t(left.length ? partly : rewind.turn ? 'rewind.turnUndone' : 'rewind.undone', { n: putBack }))
    setPhase(filesOnly ? 'failed' : 'undone')
  }

  const counts = preview?.ok ? {
    m: preview.changes.filter((change) => change.status === 'M').length,
    a: preview.changes.filter((change) => change.status === 'A').length,
    d: preview.changes.filter((change) => change.status === 'D').length
  } : null
  const label = { A: t('rewind.sA'), D: t('rewind.sD'), M: t('rewind.sM') } as const
  const choosing = phase === 'ready' || phase === 'loading'
  const options: { mode: Mode; icon: 'back' | 'file' | 'branch'; title: string; desc: string; enabled: boolean }[] = [
    ...(entryId && recordId && !previewFailed ? [{ mode: 'both' as const, icon: 'back' as const, title: t('rewind.optBoth'), desc: t('rewind.optBothDesc'), enabled: true }] : []),
    ...(entryId && (!recordId || previewFailed) ? [{ mode: 'chat' as const, icon: 'back' as const, title: t('rewind.optChat'), desc: previewFailed ? labels.chatOnly : t('rewind.optChatDesc'), enabled: true }] : []),
    ...(recordId ? [{ mode: 'files' as const, icon: 'file' as const, title: t('rewind.optFiles'), desc: t('rewind.optFilesDesc'), enabled: phase === 'loading' || filesToRestore }] : []),
    ...(entryId ? [{ mode: 'fork' as const, icon: 'branch' as const, title: t('rewind.optFork'), desc: t('rewind.optForkDesc'), enabled: true }] : [])
  ]
  const showFiles = choosing && mode !== 'fork' && !!recordId
  const onlyTurn = !!rewind.turn && !preview?.folderMissing
  const confirmLabel = onlyTurn ? t('rewind.turnConfirm') : mode === 'files' ? t('rewind.confirmFiles') : mode === 'fork' ? t('rewind.confirmFork') : t('rewind.confirm')
  const canUndo = (phase === 'done' || phase === 'failed') && (!!outcome.undoId || !!outcome.conversation)
  const recoverFiles = phase === 'failed' && !!outcome.undoId && (outcome.navigationFailed || !!outcome.conversation)
  const previewError = previewFailed && (choosing || !entryId)
  const status = previewError && (entryId || !message) ? `${labels.previewFailed} ${message}` : message

  return (
    <FormDialog
      dismissible
      busy={phase === 'working'}
      className="rewind-dialog"
      title={t(rewind.turn ? 'rewind.turnTitle' : 'rewind.title')}
      description={`「${rewind.preview.replace(/\s+/g, ' ').slice(0, 60)}」`}
      onClose={close}
      testId="rewind-dialog"
    >
      <FormDialogBody className="rewind-body">
        {choosing && options.length > 1 ? (
          <div className="rewind-options" role="radiogroup" aria-label={t('rewind.options')}>
            {options.map((option) => (
              <button
                key={option.mode}
                type="button"
                role="radio"
                aria-checked={mode === option.mode}
                className="rewind-option"
                disabled={!option.enabled}
                onClick={() => setMode(option.mode)}
                data-testid={`rewind-mode-${option.mode}`}
              >
                <span className="rewind-option-icon" aria-hidden="true"><Icon name={option.icon} size={16} /></span>
                <span className="rewind-option-text">
                  <span className="rewind-option-title">{option.title}</span>
                  <span className="rewind-option-desc">{option.desc}</span>
                </span>
              </button>
            ))}
          </div>
        ) : null}
        {showFiles && phase === 'loading' ? <div className="rewind-dim rewind-loading" role="status"><Spinner size="sm" />{t('rewind.loading')}</div> : null}
        {showFiles && preview?.ok ? (
          <div className="rewind-files-block">
            {preview.folderMissing ? <Notice tone="info" compact>{t('rewind.folderMissing')}</Notice> : null}
            {preview.gitDirLost ? <Notice tone="stall" compact data-testid="rewind-git-lost">{t('rewind.gitLost')}</Notice> : null}
            {preview.unsavedLost?.length ? <Notice tone="stall" compact data-testid="rewind-large-lost">{t('rewind.largeLost', { files: joinList(preview.unsavedLost) })}</Notice> : null}
            {preview.total === 0 ? kept.length ? null : <div className="rewind-dim">{t(onlyTurn ? 'rewind.turnNothing' : 'rewind.nothing')}</div> : counts ? (
              <>
                <div className="rewind-counts">{t('rewind.counts', { m: counts.m, a: counts.a, d: counts.d })}</div>
                <ul className="rewind-files" data-testid="rewind-files">
                  {preview.changes.map((change) => (
                    <li key={change.path}>
                      <Badge tone={CHANGE_TONE[change.status]} className="rewind-tag">{label[change.status]}</Badge>
                      <span className="rewind-path" title={change.path}>{change.path}</span>
                      {change.command ? <span className="rewind-why">{t('rewind.byCommand')}</span> : null}
                    </li>
                  ))}
                  {preview.total > preview.changes.length ? <li className="rewind-dim">{t('rewind.more', { n: preview.total - preview.changes.length })}</li> : null}
                </ul>
              </>
            ) : null}
            <KeptFiles title={t(onlyTurn ? 'rewind.turnWillKeep' : 'rewind.willKeep', { n: kept.length })} files={kept} />
            <div className="rewind-dim">{t(onlyTurn ? 'rewind.turnNote' : 'rewind.note')}</div>
          </div>
        ) : null}
        {status ? (phase === 'failed' || previewError ? <Notice tone="fail" compact>{status}</Notice> : <div className="rewind-dim" role="status">{status}</div>) : null}
        {phase === 'done' || phase === 'undone' ? <KeptFiles title={t(onlyTurn ? 'rewind.turnWasKept' : 'rewind.wasKept', { n: kept.length })} files={kept} /> : null}
        {recoverFiles ? <Notice tone="stall" compact>{labels.recoverFiles}</Notice> : null}
      </FormDialogBody>
      <FormDialogFooter>
        <Button variant="ghost" onClick={close} disabled={phase === 'working'} data-testid="rewind-done">{phase === 'failed' ? t('rewind.dismiss') : phase === 'done' || phase === 'undone' ? t('rewind.close') : t('rewind.cancel')}</Button>
        {recoverFiles && outcome.conversation ? <Button variant="outline" onClick={() => void undo(true)} data-testid="rewind-undo-files">{t('rewind.optFiles')}</Button> : null}
        {canUndo ? <Button variant="outline" onClick={() => void undo()} data-testid="rewind-undo">{outcome.navigationFailed ? t('rewind.optFiles') : t(onlyTurn ? 'rewind.turnUndo' : 'rewind.undo')}</Button> : null}
        {choosing ? <Button onClick={() => void run()} disabled={!canRun} data-testid="rewind-confirm">{confirmLabel}</Button> : null}
      </FormDialogFooter>
    </FormDialog>
  )
}

function KeptFiles({ title, files }: { title: string; files: readonly CheckpointKept[] }): JSX.Element | null {
  const { t } = useI18n()
  if (!files.length) return null
  return (
    <div className="rewind-kept" data-testid="rewind-kept">
      <div className="rewind-counts">{title}</div>
      <ul className="rewind-files">
        {files.map((file) => (
          <li key={file.path}>
            <span className="rewind-path" title={file.path}>{file.path}</span>
            <span className="rewind-why">{t(KEPT_REASON[file.reason])}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
