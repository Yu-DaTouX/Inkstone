import { useEffect, useState, type ReactElement, type ReactNode } from 'react'
import { useI18n } from '../../../i18n'
import type { AttachmentUsage, IncompleteRestoreView, StorageInfoView, SubagentStorageUsage } from '../../../../../shared/ipc'
import { BACKUP_PART_LABELS, type AutoBackupEntry, type BackupAction, type BackupActionOptions, type BackupProgress, type BackupSummary } from '../../../../../shared/data-backup'
import { useStore } from '../../../state/store'
import { subscribePush } from '../../../state/push-subscription'
import { SettingsConfirm } from '../coss/dialogs'
import { Archive, ArchiveRestore, ArrowRightLeft, Download, Eye, FolderOpen, ShieldCheck, Trash2, Upload, X } from '../../../ui/icons'
import { generalText, type GeneralText } from './general-text'
import { devicesDataText } from './devices-data-text'
import { bytesText, joinDescription } from './general-model'
import { Button, Input, SettingsCard, SettingsFold, SettingsLine, SettingsProgress, SettingsSubLine, SettingsSwitch } from '../coss/kit'
import { Done, Entry, IconAction, Item, MainAction, Meta, Note, Warn } from '../capabilities/rows'
import { settingsText } from '../settings-text'

export interface StorageFactsProps {
  info: StorageInfoView | null
  text: GeneralText
}

// 数据位置的说明：第一行是路径和体积（过长截断，悬停看全文），异常状态各占一行
export function StorageFacts({ info, text }: StorageFactsProps): ReactElement {
  if (!info) {
    return (
      <span className="block text-muted-foreground text-xs" data-testid="v3-data-location-loading">
        {text.loading}
      </span>
    )
  }
  const last = info.lastResult
  return (
    <span className="flex min-w-0 flex-col gap-0.5 text-muted-foreground text-xs" data-testid="v3-data-location">
      <span className="block truncate" title={info.realDir}>
        {info.realDir} · {text.dataSize} {bytesText(info.bytes)}
      </span>
      {info.relocated ? <span className="block truncate">{text.devicesSyncConfigured.replace('{path}', info.agentDir)}</span> : null}
      {info.strandedBackup ? (
        <span className="block text-destructive-foreground" data-testid="v3-data-stranded">
          {text.dataStranded.replace('{path}', info.strandedBackup)}
        </span>
      ) : null}
      {info.pendingTarget ? (
        <span className="block truncate" data-testid="v3-data-pending">
          {text.dataMovePending.replace('{path}', info.pendingTarget)}
        </span>
      ) : null}
      {last && !last.ok && last.error ? <span className="block text-destructive-foreground">{text.dataLastFailed.replace('{error}', last.error)}</span> : null}
    </span>
  )
}

type DataScope = 'storage' | 'backup' | 'verify' | 'restore' | 'apply' | 'session'

interface DataMessage {
  scope: DataScope
  tone: 'info' | 'fail'
  text: string
}

function MessageLine({ tone, text, testId }: { tone: 'info' | 'fail'; text: string; testId?: string }): ReactElement {
  return tone === 'fail' ? <Warn testId={testId}>{text}</Warn> : <Done testId={testId}>{text}</Done>
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function ipcReason(cause: unknown): string {
  return describe(cause).replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '')
}

function useSubagentStorage(): string {
  const { t } = useI18n()
  const [usage, setUsage] = useState<SubagentStorageUsage | null>(null)

  useEffect(() => {
    let alive = true
    const load = window.yan.subagents?.storage
    if (load) void load().then((value) => alive && setUsage(value), () => undefined)
    return () => {
      alive = false
    }
  }, [])

  if (!usage) return ''
  return t('set.dataSubagentStorage', {
    used: bytesText(usage.recordBytes + usage.sessionBytes + usage.patchBytes),
    cap: bytesText(usage.maxBytes),
    count: usage.records,
    outputs: bytesText(usage.outputsBytes),
    outputsCap: bytesText(usage.outputsMaxBytes)
  })
}

function SubagentPruneRow(): ReactElement {
  const { t } = useI18n()
  const pruneHistory = useStore((s) => s.settings?.subagentHistoryPrune !== false)
  const patchSettings = useStore((s) => s.patchSettings)
  const usage = useSubagentStorage()
  return (
    <Entry
      settingId="data-subagent-prune"
      testId="v3-data-subagent-storage"
      name={t('set.dataSubagentPrune')}
      meta={[usage || t('set.dataSubagentPruneDesc')]}
      metaTitle={joinDescription([t('set.dataSubagentPruneDesc'), usage])}
      control={
        <SettingsSwitch
          label={t('set.dataSubagentPrune')}
          checked={pruneHistory}
          onChange={(on) => void patchSettings({ subagentHistoryPrune: on })}
          testId="v3-data-subagent-prune"
        />
      }
    />
  )
}

function AttachmentsRow(): ReactElement {
  const { t } = useI18n()
  const [usage, setUsage] = useState<AttachmentUsage | null>(null)
  const [note, setNote] = useState<{ tone: 'info' | 'fail'; text: string } | null>(null)
  const [confirming, setConfirming] = useState(false)

  useEffect(() => {
    let alive = true
    void window.yan.attachments.usage().then(
      (value) => alive && setUsage(value),
      (cause) => alive && setNote({ tone: 'fail', text: ipcReason(cause) })
    )
    return () => {
      alive = false
    }
  }, [])

  const prune = async (): Promise<void> => {
    setNote({ tone: 'info', text: t('pkg.attachScanning') })
    try {
      const result = await window.yan.attachments.prune()
      setUsage(await window.yan.attachments.usage())
      setNote({ tone: 'info', text: result.removed ? t('pkg.attachDone', { n: result.removed, size: bytesText(result.bytes) }) : t('pkg.attachNone') })
    } catch (cause) {
      const reason = ipcReason(cause)
      const retryHint = t('pkg.attachRetry')
      const alreadyMentionsRetry = /请稍后重试|try again/i.test(reason)
      setNote({ tone: 'fail', text: alreadyMentionsRetry ? reason : `${reason} ${retryHint}` })
    }
  }

  const size = usage ? t('pkg.attachSize', { files: usage.files, size: bytesText(usage.bytes) }) : ''
  return (
    <>
      <Entry
        settingId="data-attachments"
        name={t('pkg.attach')}
        meta={[size, t('pkg.attachAuto')]}
        actions={<IconAction label={t('pkg.attachClean')} icon={Trash2} disabled={!usage?.files} onClick={() => setConfirming(true)} testId="v3-data-attachments-prune" />}
      >
        {note ? <MessageLine tone={note.tone} text={note.text} testId="v3-data-attachments-note" /> : null}
      </Entry>
      <SettingsConfirm
        isOpen={confirming}
        onOpenChange={setConfirming}
        title={t('pkg.attachClean')}
        description={`${t('pkg.attachDesc')}\n${t('pkg.attachCleanNote')}`}
        confirmLabel={t('pkg.attachClean')}
        tone="danger"
        onConfirm={prune}
        data-testid="v3-data-attachments-confirm"
      >
        {size}
      </SettingsConfirm>
    </>
  )
}

function IncompleteRestoresRows({ reload }: { reload: number }): ReactElement | null {
  const { lang } = useI18n()
  const local = devicesDataText(lang)
  const [items, setItems] = useState<IncompleteRestoreView[]>([])
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    void window.yan.incompleteRestores.list().then(
      (value) => alive && setItems(value),
      () => undefined
    )
    return () => {
      alive = false
    }
  }, [reload])

  const trash = async (path: string): Promise<void> => {
    setBusy(true)
    setNote(null)
    try {
      const result = await window.yan.incompleteRestores.trash(path)
      if (!result.ok) setNote(local.restoreIncompleteFailed.replace('{error}', result.error ?? ''))
      setItems(await window.yan.incompleteRestores.list())
    } catch (cause) {
      setNote(local.restoreIncompleteFailed.replace('{error}', ipcReason(cause)))
    } finally {
      setBusy(false)
    }
  }

  if (!items.length) return null
  return (
    <>
      {items.map((item) => (
        <Entry
          key={item.path}
          settingId="data-restore-incomplete"
          testId="v3-data-restore-incomplete"
          full
          name={local.restoreIncompleteTitle}
          meta={[local.restoreIncompleteDesc.replace('{path}', item.path).replace('{size}', bytesText(item.bytes))]}
          actions={
            <>
              <IconAction label={generalText(lang).dataOpen} icon={FolderOpen} onClick={() => void window.yan.revealPath(item.path)} />
              <IconAction label={local.restoreIncompleteTrash} icon={Trash2} danger disabled={busy} testId="v3-data-restore-incomplete-trash" onClick={() => void trash(item.path)} />
            </>
          }
        >
          {item.error ? <Warn>{item.error}</Warn> : null}
        </Entry>
      ))}
      {note ? <Item><Warn>{note}</Warn></Item> : null}
    </>
  )
}

function OldCopyRow({ info, onChanged }: { info: StorageInfoView | null; onChanged: () => Promise<void> }): ReactElement | null {
  const { lang } = useI18n()
  const local = devicesDataText(lang)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  if (!info?.oldCopy) return null
  const oldCopy = info.oldCopy
  const trash = async (): Promise<void> => {
    setBusy(true)
    setNote(null)
    try {
      const result = await window.yan.storage.trashOldCopy(oldCopy.path)
      if (!result.ok) setNote(local.oldCopyFailed.replace('{error}', result.error ?? ''))
      await onChanged()
    } catch (cause) {
      setNote(local.oldCopyFailed.replace('{error}', ipcReason(cause)))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Entry
      settingId="data-old-copy"
      testId="v3-data-old-copy"
      full
      name={local.oldCopyTitle}
      meta={[local.oldCopyDesc.replace('{path}', oldCopy.path).replace('{size}', bytesText(oldCopy.bytes))]}
      actions={
        <>
          <IconAction label={generalText(lang).dataOpen} icon={FolderOpen} testId="v3-data-old-copy-open" onClick={() => void window.yan.revealPath(oldCopy.path)} />
          <IconAction label={local.oldCopyTrash} icon={Trash2} danger disabled={busy} testId="v3-data-old-copy-trash" onClick={() => void trash()} />
        </>
      }
    >
      {note ? <Warn>{note}</Warn> : null}
    </Entry>
  )
}

function AutoBackupsRows({
  busy,
  onPreview,
  onApply
}: {
  busy: boolean
  onPreview: (path: string) => void
  onApply: (path: string) => void
}): ReactElement | null {
  const { lang } = useI18n()
  const local = devicesDataText(lang)
  const text = generalText(lang)
  const [items, setItems] = useState<AutoBackupEntry[]>([])
  const [note, setNote] = useState('')

  useEffect(() => {
    let alive = true
    void window.yan.autoBackups
      ?.list()
      .then((list) => {
        if (alive) setItems(list)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  if (!items.length) return null

  const restoreCore = async (path: string): Promise<void> => {
    setNote('')
    try {
      const res = await window.yan.autoBackups.restoreCore(path)
      if (!res.ok && !res.cancelled) setNote(res.error || local.transferFailed)
    } catch (cause) {
      setNote(describe(cause))
    }
  }

  const trash = async (path: string): Promise<void> => {
    setNote('')
    try {
      const res = await window.yan.autoBackups.trash(path)
      if (!res.ok) setNote(local.restoreIncompleteFailed.replace('{error}', res.error || local.transferFailed))
      setItems(await window.yan.autoBackups.list())
    } catch (cause) {
      setNote(local.restoreIncompleteFailed.replace('{error}', describe(cause)))
    }
  }

  return (
    <>
      {items.map((item) => {
        const when = new Date(item.createdAt).toLocaleString()
        const desc = local.dataAutoBackupsDesc
          .replace('{date}', when)
          .replace('{files}', String(item.files))
          .replace('{size}', bytesText(item.bytes))
          .replace('{partial}', item.core ? local.dataAutoBackupCore : item.partial ? local.dataAutoBackupPartial : '')
        return (
          <Entry
            key={item.path}
            testId="v3-data-auto-backup"
            name={local.dataAutoBackupsTitle}
            meta={[desc]}
            metaTitle={item.path}
            actions={
              <>
                <IconAction label={text.dataOpen} icon={FolderOpen} disabled={busy} onClick={() => void window.yan.revealPath(item.path)} />
                <IconAction label={local.dataAutoBackupPreview} icon={Eye} disabled={busy} onClick={() => onPreview(item.path)} />
                {item.core
                  ? <IconAction label={local.dataAutoBackupRestoreCore} icon={ArchiveRestore} disabled={busy} onClick={() => void restoreCore(item.path)} />
                  : <IconAction label={local.dataAutoBackupApply} icon={ArchiveRestore} disabled={busy} onClick={() => onApply(item.path)} />}
                <IconAction label={local.restoreIncompleteTrash} icon={Trash2} danger disabled={busy} onClick={() => void trash(item.path)} />
              </>
            }
          />
        )
      })}
      {note ? <Item><Warn>{note}</Warn></Item> : null}
    </>
  )
}

function ArchivedCompressionRow(): ReactElement {
  const { lang } = useI18n()
  const text = generalText(lang)
  const settings = useStore((s) => s.settings)
  const patchSettings = useStore((s) => s.patchSettings)
  const [compression, setCompression] = useState<{ supported: boolean; files: number; savedBytes: number } | null>(null)
  const [compressing, setCompressing] = useState(false)
  const compressEnabled = settings?.compressArchivedSessions !== false

  const runCompression = (run: boolean): void => {
    setCompressing(run)
    void window.yan.archivedCompression(run).then(setCompression).catch(() => undefined).finally(() => setCompressing(false))
  }

  useEffect(() => {
    let alive = true
    if (compressEnabled) runCompression(true)
    else void window.yan.archivedCompression(false).then((next) => { if (alive) setCompression(next) }).catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  const state = compressing
    ? text.sessionCompressRunning
    : compression && compression.files > 0
      ? text.sessionCompressSaved.replace('{n}', String(compression.files)).replace('{size}', `${Math.round(compression.savedBytes / 1_048_576)} MB`)
      : compressEnabled && compression
        ? text.sessionCompressNone
        : ''
  return (
    <Entry
      settingId="session-compress-archived"
      name={text.sessionCompress}
      meta={compression && !compression.supported ? [text.sessionCompressUnsupported] : [text.sessionCompressDesc, state]}
      control={
        <SettingsSwitch
          label={text.sessionCompress}
          checked={compressEnabled}
          disabled={!compression?.supported}
          onChange={(on) => {
            void patchSettings({ compressArchivedSessions: on }).then(() => { if (on) runCompression(true) }).catch(() => undefined)
          }}
          testId="v3-session-compress-archived"
        />
      }
    />
  )
}

export function DataSettings(): ReactElement {
  const { lang, t } = useI18n()
  const text = generalText(lang)
  const labels = settingsText(lang)
  const local = devicesDataText(lang)
  const session = useStore((s) => s.session)
  const [info, setInfo] = useState<StorageInfoView | null>(null)
  const [target, setTarget] = useState<string | null>(null)
  const [busy, setBusy] = useState<DataScope | 'import' | null>(null)
  const [summary, setSummary] = useState<{ action: 'create' | 'verify' | 'restore' | 'apply'; value: BackupSummary } | null>(null)
  const [message, setMessage] = useState<DataMessage | null>(null)
  const [incompleteTick, setIncompleteTick] = useState(0)
  const [includeCreds, setIncludeCreds] = useState(false)
  const [createPassphrase, setCreatePassphrase] = useState('')
  const [pendingApplyPath, setPendingApplyPath] = useState<string | null>(null)
  const [applyPassphrase, setApplyPassphrase] = useState('')
  const [progress, setProgress] = useState<BackupProgress | null>(null)

  useEffect(() => {
    if (typeof window.yan.onPush !== 'function') return
    return subscribePush('backup-progress', ({ payload }) => setProgress(payload))
  }, [])

  useEffect(() => {
    void window.yan.storage
      .info()
      .then((value) => setInfo(value))
      .catch((cause) => setMessage({ scope: 'storage', tone: 'fail', text: describe(cause) }))
  }, [])

  const loadInfo = async (): Promise<void> => {
    try {
      setInfo(await window.yan.storage.info())
    } catch (cause) {
      setMessage({ scope: 'storage', tone: 'fail', text: describe(cause) })
    }
  }

  const pick = async (): Promise<void> => {
    setMessage(null)
    try {
      const dir = await window.yan.storage.pick()
      if (dir) setTarget(dir)
    } catch (cause) {
      setMessage({ scope: 'storage', tone: 'fail', text: describe(cause) })
    }
  }

  const move = async (): Promise<void> => {
    if (!target) return
    setBusy('storage')
    setMessage(null)
    try {
      const result = await window.yan.storage.schedule(target, true)
      if (result.ok) {
        setMessage({ scope: 'storage', tone: 'info', text: text.dataMoveScheduled })
        setTarget(null)
        await loadInfo()
      } else {
        setMessage({ scope: 'storage', tone: 'fail', text: result.error ?? text.dataMoveConfirm })
      }
    } catch (cause) {
      setMessage({ scope: 'storage', tone: 'fail', text: describe(cause) })
    } finally {
      setBusy(null)
    }
  }

  const backup = async (action: BackupAction, options?: BackupActionOptions): Promise<void> => {
    const summaryAction = action === 'open-restored' ? 'restore' : action
    const scope: DataScope = summaryAction === 'create' ? 'backup' : summaryAction
    setBusy(scope)
    setMessage(null)
    if (action !== 'open-restored') setSummary(null)
    try {
      const effectiveOptions: BackupActionOptions =
        action === 'create' && includeCreds
          ? { ...options, passphrase: createPassphrase }
          : { ...options }
      const result = await window.yan.backup(action, effectiveOptions)
      if (result.ok) {
        setSummary({ action: summaryAction, value: result.summary })
        if (action === 'create') {
          setCreatePassphrase('')
        }
        if (action === 'apply') {
          setPendingApplyPath(null)
          setApplyPassphrase('')
        }
      } else if (action === 'apply' && result.error === 'NEED_PASSPHRASE') {
        setPendingApplyPath(result.path ?? options?.sourcePath ?? '')
        setMessage({ scope: 'apply', tone: 'info', text: local.dataBackupApplyCredHint })
      } else if (!result.cancelled) {
        setMessage({ scope, tone: 'fail', text: result.error ?? text.dataBackup })
      }
    } catch (cause) {
      setMessage({ scope, tone: 'fail', text: describe(cause) })
    } finally {
      setBusy(null)
      if (action === 'restore' || action === 'apply') setIncompleteTick((value) => value + 1)
    }
  }

  const exportSession = async (): Promise<void> => {
    setBusy('session')
    setMessage(null)
    try {
      const path = session?.conversationFile ?? session?.sessionFile
      const result = await window.yan.sessionTransfer.exportSession(path)
      if (result.ok && result.path) setMessage({ scope: 'session', tone: 'info', text: local.exportDone.replace('{path}', result.path) })
      else if (!result.cancelled) setMessage({ scope: 'session', tone: 'fail', text: result.error || local.transferFailed })
    } catch (cause) {
      setMessage({ scope: 'session', tone: 'fail', text: describe(cause) })
    } finally {
      setBusy(null)
    }
  }

  const importSession = async (): Promise<void> => {
    setBusy('import')
    setMessage(null)
    try {
      const result = await window.yan.sessionTransfer.importSession()
      if (result.ok && result.sessionId) {
        await useStore.getState().refreshSessions()
        setMessage({ scope: 'session', tone: 'info', text: local.importDone.replace('{id}', result.sessionId) })
      } else if (!result.cancelled) setMessage({ scope: 'session', tone: 'fail', text: result.error || local.transferFailed })
    } catch (cause) {
      setMessage({ scope: 'session', tone: 'fail', text: describe(cause) })
    } finally {
      setBusy(null)
    }
  }

  // 一次操作的结果：成功一行（绿点 + 文件数 + 路径），内容超限或备份期间有变化再各加一行提醒
  const summaryBody = (action: 'create' | 'verify' | 'restore' | 'apply'): ReactNode => {
    if (summary?.action !== action) return null
    const { skipped, changed, changedTotal } = summary.value
    const done = (action === 'restore' ? local.dataBackupRestored : action === 'apply' ? local.dataBackupApplied : text.dataBackupChecked)
      .replace('{files}', String(summary.value.files))
      .replace('{size}', bytesText(summary.value.bytes))
    const changeLabel = (kind: 'modified' | 'removed' | 'added'): string => (kind === 'removed' ? ` (${local.backupRemoved})` : kind === 'added' ? ` (${local.backupAdded})` : '')
    return (
      <>
        <Done testId="v3-data-backup-summary">
          <span className="min-w-0 truncate" title={summary.value.path}>{done} · {summary.value.path}</span>
        </Done>
        {skipped?.length ? (
          <Note tone="caution">
            <span data-testid="v3-data-backup-skipped">
              {local.backupSkipped.replace('{parts}', skipped.map((item) => `${BACKUP_PART_LABELS[item.part][lang === 'en-US' ? 'en' : 'zh']} (${item.files}, ${bytesText(item.bytes)})`).join(' / '))}
            </span>
          </Note>
        ) : null}
        {changed?.length ? (
          <Note tone="caution">
            <span data-testid="v3-data-backup-changed">
              {local.backupChanged
                .replace('{count}', String(changedTotal ?? changed.length))
                .replace('{files}', changed.slice(0, 5).map((item) => `${item.path}${changeLabel(item.kind)}`).join(' / '))}
            </span>
          </Note>
        ) : null}
      </>
    )
  }

  const scopeMessage = (scope: DataScope): ReactNode =>
    message?.scope === scope ? <MessageLine tone={message.tone} text={message.text} /> : null

  const openSummary = (action: 'create' | 'verify' | 'restore' | 'apply'): ReactElement | null =>
    summary?.action === action ? <IconAction label={text.dataOpen} icon={FolderOpen} onClick={() => void window.yan.revealPath(summary.value.path)} /> : null

  const cancelMove = async (): Promise<void> => {
    setBusy('storage')
    setMessage(null)
    try {
      await window.yan.storage.cancel()
      await loadInfo()
    } catch (cause) {
      setMessage({ scope: 'storage', tone: 'fail', text: describe(cause) })
    } finally {
      setBusy(null)
    }
  }
  const canMove = Boolean(info?.movable && !info.pendingTarget)

  const backupBusy = busy === 'backup' || busy === 'verify' || busy === 'restore' || busy === 'apply'
  const progressPhaseText = (phase: BackupProgress['phase']): string => {
    switch (phase) {
      case 'scan':
        return local.backupProgressScan
      case 'verify':
        return local.backupProgressVerify
      case 'copy':
        return local.backupProgressCopy
      case 'rebase':
        return local.backupProgressRebase
      case 'credentials':
        return local.backupProgressCredentials
    }
  }
  const progressPercent = progress && progress.total > 0
    ? Math.min(100, Math.max(0, Math.round((progress.bytesTotal && progress.bytesTotal > 0 ? (progress.bytesDone ?? 0) / progress.bytesTotal : progress.done / progress.total) * 100)))
    : null
  const progressDetail = progress
    ? [
        progressPhaseText(progress.phase),
        progress.total > 0 ? `${progress.done} / ${progress.total}` : '',
        progress.bytesTotal && progress.bytesTotal > 0 ? `${bytesText(progress.bytesDone ?? 0)} / ${bytesText(progress.bytesTotal)}` : ''
      ]
        .filter(Boolean)
        .join(' · ')
    : local.backupProgressWorking
  const applyWith = (extra: BackupActionOptions): void =>
    void backup('apply', { ...(pendingApplyPath ? { sourcePath: pendingApplyPath } : {}), ...extra })

  return (
    <section className="flex min-w-0 flex-col gap-6" data-testid="v3-data-settings">
      <SettingsCard title={labels.groupDataBackup}>
        {backupBusy || progress ? (
          <Item testId="v3-data-backup-progress">
            <span role="status">
              <Meta>{progressDetail}</Meta>
              <SettingsProgress label={progressDetail} value={progressPercent} />
            </span>
          </Item>
        ) : null}
        <SettingsLine
          settingId="data-backup-create"
          label={text.dataBackupCreate}
          description={text.dataBackupDesc}
          control={
            <span className="flex items-center gap-1">
              {openSummary('create')}
              <MainAction
                icon={Archive}
                loading={busy === 'backup'}
                disabled={busy !== null || (includeCreds && createPassphrase.length < 4)}
                testId="v3-data-backup-create"
                onClick={() => void backup('create')}
              >
                {text.dataBackupCreateAction}
              </MainAction>
            </span>
          }
          sub={
            <SettingsSubLine
              settingId="data-backup-creds"
              label={local.dataBackupIncludeCreds}
              control={
                <span className="flex w-full items-center justify-end gap-2">
                  {includeCreds ? (
                    <Input
                      size="sm"
                      type="password"
                      aria-label={local.dataBackupPassphrasePlaceholder}
                      placeholder={local.dataBackupPassphrasePlaceholder}
                      value={createPassphrase}
                      onValueChange={setCreatePassphrase}
                      data-testid="v3-data-backup-passphrase"
                    />
                  ) : null}
                  <SettingsSwitch
                    label={local.dataBackupIncludeCreds}
                    checked={includeCreds}
                    onChange={(on) => {
                      setIncludeCreds(on)
                      if (!on) setCreatePassphrase('')
                    }}
                    testId="v3-data-backup-creds-toggle"
                  />
                </span>
              }
            />
          }
          body={summary?.action === 'create' || message?.scope === 'backup' ? <>{scopeMessage('backup')}{summaryBody('create')}</> : undefined}
        />
        <Entry
          settingId="data-backup-apply"
          full
          name={local.dataBackupApply}
          meta={[local.dataBackupApplyDesc]}
          actions={
            <>
              {openSummary('apply')}
              <IconAction
                label={local.dataBackupApplyAction}
                icon={ArchiveRestore}
                busy={busy === 'apply'}
                disabled={busy !== null}
                testId="v3-data-backup-apply"
                onClick={() => void backup('apply')}
              />
            </>
          }
        >
          {scopeMessage('apply')}
          {pendingApplyPath !== null ? (
            <span className="flex items-center gap-2">
              <Input
                size="sm"
                type="password"
                className="max-w-60"
                aria-label={local.dataBackupDecryptPlaceholder}
                placeholder={local.dataBackupDecryptPlaceholder}
                value={applyPassphrase}
                onValueChange={setApplyPassphrase}
                data-testid="v3-data-backup-apply-passphrase"
              />
              <Button size="sm" disabled={busy !== null || !applyPassphrase} onClick={() => applyWith({ passphrase: applyPassphrase })}>
                {local.dataBackupApplyAction}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => applyWith({ skipCredentials: true })}>
                {local.dataBackupApplySkipCreds}
              </Button>
            </span>
          ) : null}
          {summaryBody('apply')}
        </Entry>
        <Entry
          settingId="data-backup-verify"
          name={text.dataBackupVerify}
          meta={[local.dataBackupVerifyDesc]}
          actions={
            <>
              {openSummary('verify')}
              <IconAction
                label={text.dataBackupVerifyAction}
                icon={ShieldCheck}
                busy={busy === 'verify'}
                disabled={busy !== null}
                testId="v3-data-backup-verify"
                onClick={() => void backup('verify')}
              />
            </>
          }
        >
          {scopeMessage('verify')}
          {summaryBody('verify')}
        </Entry>
        <Entry
          settingId="data-backup-restore"
          full
          name={local.dataBackupRestore}
          meta={[local.dataBackupRestoreDesc]}
          actions={
            <>
              {openSummary('restore')}
              {summary?.action === 'restore' ? (
                <MainAction disabled={busy !== null} testId="v3-data-backup-open-restored" onClick={() => void backup('open-restored')}>
                  {local.dataBackupOpenRestored}
                </MainAction>
              ) : null}
              <IconAction
                label={text.dataBackupRestoreAction}
                icon={Eye}
                busy={busy === 'restore'}
                disabled={busy !== null}
                testId="v3-data-backup-restore"
                onClick={() => void backup('restore')}
              />
            </>
          }
        >
          {scopeMessage('restore')}
          {summaryBody('restore')}
        </Entry>
        <AutoBackupsRows
          busy={busy !== null}
          onPreview={(path) => void backup('restore', { sourcePath: path })}
          onApply={(path) => void backup('apply', { sourcePath: path })}
        />
        <IncompleteRestoresRows reload={incompleteTick} />
      </SettingsCard>

      <SettingsFold label={labels.advanced} testId="v3-data-advanced">
        <div className="flex flex-col gap-6">
          <SettingsCard title={labels.groupDataStorage}>
            <SettingsLine
              settingId="data-location"
              label={text.dataLocation}
              description={<StorageFacts info={info} text={text} />}
              control={info ? <IconAction label={text.dataOpen} icon={FolderOpen} onClick={() => void window.yan.revealPath(info.realDir)} /> : undefined}
            />
            <Entry
              settingId="data-move"
              full
              name={text.dataMove}
              meta={[target ? text.dataTarget.replace('{path}', target) : info && !info.movable ? text.dataNotMovable : local.dataMoveDesc]}
              actions={
                info?.pendingTarget ? (
                  <IconAction label={t('set.dataCancelScheduledMove')} icon={X} disabled={busy !== null} testId="v3-data-move-cancel" onClick={() => void cancelMove()} />
                ) : canMove && target ? (
                  <>
                    <IconAction label={text.cancel} icon={X} escCancel disabled={busy !== null} onClick={() => setTarget(null)} />
                    <MainAction loading={busy === 'storage'} disabled={busy !== null} testId="v3-data-move-confirm" onClick={() => void move()}>
                      {text.dataMoveConfirm}
                    </MainAction>
                  </>
                ) : canMove ? (
                  <IconAction label={text.dataMove} icon={ArrowRightLeft} testId="v3-data-move" onClick={() => void pick()} />
                ) : null
              }
            >
              {scopeMessage('storage')}
            </Entry>
            <OldCopyRow info={info} onChanged={loadInfo} />
            <SubagentPruneRow />
            <ArchivedCompressionRow />
            <AttachmentsRow />
          </SettingsCard>

          <SettingsCard title={local.sessionTransfer}>
            <Entry
              name={local.sessionBundle}
              meta={[local.dataTransferDesc]}
              actions={
                <>
                  <span className="inline-flex" data-setting-id="data-session-export">
                    <IconAction
                      label={local.exportSession}
                      icon={Upload}
                      busy={busy === 'session'}
                      disabled={busy !== null || !session?.sessionId}
                      testId="v3-data-export"
                      onClick={() => void exportSession()}
                    />
                  </span>
                  <span className="inline-flex" data-setting-id="data-session-import">
                    <IconAction
                      label={local.importSession}
                      icon={Download}
                      busy={busy === 'import'}
                      disabled={busy !== null}
                      testId="v3-data-import"
                      onClick={() => void importSession()}
                    />
                  </span>
                </>
              }
            >
              {scopeMessage('session')}
            </Entry>
          </SettingsCard>
        </div>
      </SettingsFold>
    </section>
  )
}
