import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'
import type { SessionChangeFile } from '../../../../shared/checkpoints'
import { EmptyState, Notice, Spinner, Button } from '../../ui'
import { ConfirmDialog } from '../../ui-coss/form-dialogs'
import { useI18n } from '../../i18n'
import type { DiffViewMode } from '../diff'
import { ChangesFileDiff } from './ChangesFileDiff'
import { splitChangePath } from './ChangeEntryLabel'
import { WORKING_SCOPE } from './changes-scope'
import { distinctChangeDirs } from './file-list'
import type { ChangeItem, ChangesAnnotate, PatchLoader } from './types'
import type { ChangesText } from './text'

type Listing =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; since: number | null; files: SessionChangeFile[]; total: number }

function asItem(file: SessionChangeFile): ChangeItem {
  return {
    path: file.path,
    status: file.status,
    untracked: false,
    ...(file.added === null ? {} : { added: file.added }),
    ...(file.removed === null ? {} : { removed: file.removed })
  }
}

// A folder outside Git has no status to read, so this pane compares the files
// with the checkpoint saved before the session's first message instead.
export function SessionChanges({ cwd, tick, text, lang, mode, schedule, annotate, onRefresh }: {
  cwd: string
  tick: number
  text: ChangesText
  lang: string
  mode: DiffViewMode
  schedule: <T>(run: () => Promise<T>) => Promise<T>
  annotate?: ChangesAnnotate
  onRefresh: () => void
}): ReactElement {
  const { t } = useI18n()
  const [listing, setListing] = useState<Listing>({ kind: 'loading' })
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [pending, setPending] = useState<SessionChangeFile | null>(null)
  const [reverting, setReverting] = useState(false)
  const [failure, setFailure] = useState('')
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let alive = true
    void window.yan.checkpoints.sessionChanges().then(
      (res) => {
        if (!alive) return
        setListing(res.ok ? { kind: 'ready', since: res.since, files: res.files, total: res.total } : { kind: 'error', message: res.error ?? '' })
      },
      (error: unknown) => { if (alive) setListing({ kind: 'error', message: error instanceof Error ? error.message : String(error) }) }
    )
    return () => { alive = false }
  }, [cwd, tick, reload])

  const files = listing.kind === 'ready' ? listing.files : []
  const dirs = useMemo(() => distinctChangeDirs(files.map((file) => file.path)), [files])
  const toggle = useCallback((path: string) => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }, [])
  const refresh = useCallback(() => {
    setReload((n) => n + 1)
    onRefresh()
  }, [onRefresh])
  const loadPatch = useMemo<PatchLoader>(() => {
    const versions = new Map(files.map((file) => [file.path, file.version]))
    return async (_cwd, path) => {
      const res = await window.yan.checkpoints.fileDiff(path, versions.get(path) ?? '')
      if (!res.ok) throw new Error(res.error ?? '')
      return { patch: res.patch, truncated: res.truncated, binary: res.binary }
    }
  }, [files])

  const confirmRevert = async (): Promise<void> => {
    const item = pending
    if (!item) return
    setReverting(true)
    setFailure('')
    try {
      const res = await window.yan.checkpoints.revertFile(item.path, item.version)
      if (!res.ok) setFailure(t('changes.revertFailed', { error: res.error ?? '' }))
    } catch (error) {
      setFailure(t('changes.revertFailed', { error: error instanceof Error ? error.message : String(error) }))
    } finally {
      setReverting(false)
      setPending(null)
      refresh()
    }
  }

  if (listing.kind === 'loading') {
    return <EmptyState size="sm" role="status" icon={<Spinner size="sm" />} title={text.loading} className="changes-pane__empty" />
  }
  if (listing.kind === 'error') {
    return (
      <Notice tone="fail" compact className="changes-pane__hint" action={<Button size="xs" onPress={refresh}>{text.retry}</Button>}>
        {listing.message || text.notRepo}
      </Notice>
    )
  }
  if (listing.since === null) {
    return <EmptyState size="sm" title={text.notRepo} description={t('changes.session.none')} className="changes-pane__empty" data-testid="session-changes-none" />
  }

  return (
    <div className="changes-pane__session" data-testid="session-changes">
      <Notice variant="hint" className="changes-pane__hint">
        {t('changes.session.title', { count: listing.total })}
      </Notice>
      {failure ? (
        <Notice tone="fail" compact className="changes-pane__hint" data-testid="session-changes-failure">
          {failure}
        </Notice>
      ) : null}
      {listing.total > files.length ? (
        <Notice variant="hint" className="changes-pane__hint">
          {t('changes.session.more', { shown: files.length, total: listing.total })}
        </Notice>
      ) : null}
      {files.length === 0 ? (
        <EmptyState size="sm" title={t('changes.session.empty')} className="changes-pane__empty" />
      ) : (
        <div className="changes-pane__main">
          {files.map((file) => {
            const item = asItem(file)
            return (
              <ChangesFileDiff
                key={file.version}
                testId="session-changes-file"
                item={item}
                dir={dirs.get(file.path) ?? ''}
                entry={file.binary ? { state: 'binary' } : undefined}
                cwd={cwd}
                request={WORKING_SCOPE}
                loader={loadPatch}
                schedule={schedule}
                tick={tick + reload}
                lang={lang}
                text={text}
                mode={mode}
                expanded={expanded.has(file.path)}
                onToggle={toggle}
                onRetry={refresh}
                annotate={annotate}
                revert={{ label: t('changes.revert'), onPress: () => setPending(file) }}
              />
            )
          })}
        </div>
      )}
      <ConfirmDialog
        isOpen={pending !== null}
        onOpenChange={(open) => { if (!open && !reverting) setPending(null) }}
        title={t('changes.revertTitle', { name: pending ? splitChangePath(pending.path).name : '' })}
        description={pending?.status === 'A' ? t('changes.revertNewDesc') : t('changes.revertSessionDesc')}
        confirmLabel={t('changes.revertConfirm')}
        tone="danger"
        isPending={reverting}
        onConfirm={confirmRevert}
        confirmTestId="changes-revert-ok"
        data-testid="changes-revert-confirm"
      />
    </div>
  )
}
