import { useEffect, useRef, useState, type JSX } from 'react'
import type { CheckpointPreview, CheckpointRestoreResult } from '../../../../shared/checkpoints'
import { useT } from '../../i18n'
import { useStore } from '../../state/store'
import { forkAt } from '../../lib/fork'
import { Badge, Notice, Spinner, type BadgeTone } from '../../ui'
import { Button } from '../../ui-coss/button'
import { FormDialog, FormDialogBody, FormDialogFooter } from '../../ui-coss/form-dialogs'
import { Icon } from './Icon'
import { moveConversationBefore, returnConversationTo } from './rewind-actions'
import './rewind-dialog.css'

const CHANGE_TONE: Record<'A' | 'D' | 'M', BadgeTone> = { A: 'fail', D: 'ok', M: 'stall' }

type Phase = 'loading' | 'ready' | 'working' | 'done' | 'undone' | 'failed'
type Mode = 'both' | 'files' | 'fork'

interface Outcome {
  undoId?: string
  previousLeaf?: string | null
}

function failure(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function restoreFiles(recordId: string): Promise<CheckpointRestoreResult> {
  return window.yan.checkpoints.restore(recordId).catch((error: unknown) => ({ ok: false, error: failure(error), restored: 0 }))
}

// 「回到这里」：以前的编辑、回退代码、分支三个按钮合成一个，在这里选对话和文件怎么回去
export function RewindDialogV3({ ownerKey, active }: { ownerKey: string; active: boolean }): JSX.Element | null {
  const t = useT()
  const rewind = useStore((s) => s.rewind)
  const close = useStore((s) => s.closeRewind)
  const [phase, setPhase] = useState<Phase>('loading')
  const [mode, setMode] = useState<Mode>('files')
  const [preview, setPreview] = useState<CheckpointPreview | null>(null)
  const [outcome, setOutcome] = useState<Outcome>({})
  const [message, setMessage] = useState('')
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
    setMode(rewind.entryId ? 'both' : 'files')
    setPreview(null)
    setOutcome({})
    setMessage('')
    if (!rewind.recordId) {
      setPhase('ready')
      return undefined
    }
    setPhase('loading')
    let alive = true
    const unreadable = (error: string): void => {
      setMessage(error)
      // 文件比不了时还能只回退对话
      setPhase(rewind.entryId ? 'ready' : 'failed')
    }
    void window.yan.checkpoints.preview(rewind.recordId).then((result) => {
      if (!alive || generation.current !== gen) return
      setPreview(result)
      if (result.ok) setPhase('ready')
      else unreadable(result.error ?? '')
    }).catch((error: unknown) => {
      if (!alive || generation.current !== gen) return
      unreadable(failure(error))
    })
    return () => { alive = false }
  }, [rewind])

  if (!rewind) return null

  const filesToRestore = !!recordId && !!preview?.ok && preview.total > 0
  const touchesFiles = mode === 'files' || (mode === 'both' && filesToRestore)

  const run = async (): Promise<void> => {
    const gen = generation.current
    setPhase('working')
    setMessage('')
    if (mode === 'fork') {
      if (!entryId) return
      close()
      void forkAt(entryId)
      return
    }
    let undoId: string | undefined
    let restored = 0
    if (touchesFiles && recordId) {
      const result = await restoreFiles(recordId)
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
    }
    if (mode === 'files' || !entryId) {
      setOutcome({ undoId })
      setMessage(t('rewind.done', { n: restored }))
      setPhase('done')
      return
    }
    const moved = await moveConversationBefore(entryId).catch((error: unknown) => ({ ok: false as const, error: failure(error) }))
    if (generation.current !== gen) return
    if (!moved.ok) {
      setOutcome({ undoId })
      setMessage(t('rewind.failed', { error: moved.error }))
      setPhase('failed')
      return
    }
    if (rewind.composerText) useStore.getState().insertIntoComposer(rewind.composerText)
    setOutcome({ undoId, previousLeaf: moved.previousLeaf })
    setMessage(touchesFiles ? t('rewind.doneBoth', { n: restored }) : t('rewind.doneChat'))
    setPhase('done')
  }

  const undo = async (): Promise<void> => {
    const gen = generation.current
    setPhase('working')
    if (outcome.previousLeaf) {
      const back = await returnConversationTo(outcome.previousLeaf).catch((error: unknown) => ({ ok: false, error: failure(error) }))
      if (generation.current !== gen) return
      if (!back.ok) {
        setMessage(t('rewind.failed', { error: back.error ?? '' }))
        setPhase('failed')
        return
      }
      setOutcome((prev) => ({ ...prev, previousLeaf: undefined }))
    }
    if (outcome.undoId) {
      const result = await window.yan.checkpoints.undo(outcome.undoId).catch((error: unknown) => ({ ok: false, error: failure(error), restored: 0 }))
      if (generation.current !== gen) return
      if (!result.ok) {
        setMessage(t('rewind.failed', { error: result.error ?? '' }))
        setPhase('failed')
        return
      }
    }
    setOutcome({})
    setMessage(t('rewind.undone'))
    setPhase('undone')
  }

  const counts = preview?.ok ? {
    m: preview.changes.filter((change) => change.status === 'M').length,
    a: preview.changes.filter((change) => change.status === 'A').length,
    d: preview.changes.filter((change) => change.status === 'D').length
  } : null
  const label = { A: t('rewind.sA'), D: t('rewind.sD'), M: t('rewind.sM') } as const
  const choosing = phase === 'ready' || phase === 'loading'
  const options: { mode: Mode; icon: 'back' | 'file' | 'branch'; title: string; desc: string; enabled: boolean }[] = [
    ...(entryId ? [{
      mode: 'both' as const,
      icon: 'back' as const,
      title: recordId ? t('rewind.optBoth') : t('rewind.optChat'),
      desc: recordId ? t('rewind.optBothDesc') : t('rewind.optChatDesc'),
      enabled: true
    }] : []),
    ...(recordId ? [{ mode: 'files' as const, icon: 'file' as const, title: t('rewind.optFiles'), desc: t('rewind.optFilesDesc'), enabled: phase === 'loading' || filesToRestore }] : []),
    ...(entryId ? [{ mode: 'fork' as const, icon: 'branch' as const, title: t('rewind.optFork'), desc: t('rewind.optForkDesc'), enabled: true }] : [])
  ]
  const showFiles = choosing && mode !== 'fork' && !!recordId
  const canRun = phase === 'ready' && (mode === 'files' ? filesToRestore : !!entryId)
  const confirmLabel = mode === 'files' ? t('rewind.confirmFiles') : mode === 'fork' ? t('rewind.confirmFork') : t('rewind.confirm')
  const canUndo = (phase === 'done' || phase === 'failed') && (!!outcome.undoId || !!outcome.previousLeaf)
  const previewFailed = choosing && !!preview && !preview.ok

  return (
    <FormDialog
      dismissible
      busy={phase === 'working'}
      className="rewind-dialog"
      title={t('rewind.title')}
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
            {preview.unsavedLost?.length ? <Notice tone="stall" compact data-testid="rewind-large-lost">{t('rewind.largeLost', { files: preview.unsavedLost.join('、') })}</Notice> : null}
            {preview.total === 0 ? <div className="rewind-dim">{t('rewind.nothing')}</div> : counts ? (
              <>
                <div className="rewind-counts">{t('rewind.counts', { m: counts.m, a: counts.a, d: counts.d })}</div>
                <ul className="rewind-files" data-testid="rewind-files">
                  {preview.changes.map((change) => (
                    <li key={change.path}>
                      <Badge tone={CHANGE_TONE[change.status]} className="rewind-tag">{label[change.status]}</Badge>
                      <span className="rewind-path" title={change.path}>{change.path}</span>
                    </li>
                  ))}
                  {preview.total > preview.changes.length ? <li className="rewind-dim">{t('rewind.more', { n: preview.total - preview.changes.length })}</li> : null}
                </ul>
                <div className="rewind-dim">{t('rewind.note')}</div>
              </>
            ) : null}
          </div>
        ) : null}
        {message ? (phase === 'failed' || previewFailed ? <Notice tone="fail" compact>{message}</Notice> : <div className="rewind-dim" role="status">{message}</div>) : null}
      </FormDialogBody>
      <FormDialogFooter>
        <Button variant="ghost" onClick={close} disabled={phase === 'working'} data-testid="rewind-done">{phase === 'failed' ? t('rewind.dismiss') : phase === 'done' || phase === 'undone' ? t('rewind.close') : t('rewind.cancel')}</Button>
        {canUndo ? <Button variant="outline" onClick={() => void undo()} data-testid="rewind-undo">{t('rewind.undo')}</Button> : null}
        {choosing ? <Button onClick={() => void run()} disabled={!canRun} data-testid="rewind-confirm">{confirmLabel}</Button> : null}
      </FormDialogFooter>
    </FormDialog>
  )
}
