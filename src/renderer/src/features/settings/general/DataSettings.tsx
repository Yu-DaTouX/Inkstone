import { useEffect, useState, type ReactElement } from 'react'
import { useI18n } from '../../../i18n'
import type { AttachmentUsage, IncompleteRestoreView, StorageInfoView, SubagentStorageUsage } from '../../../../../shared/ipc'
import { BACKUP_PART_LABELS, type AutoBackupEntry, type BackupAction, type BackupActionOptions, type BackupProgress, type BackupSummary } from '../../../../../shared/data-backup'
import { useStore } from '../../../state/store'
import { Button, ConfirmDialog, Notice, ProgressBar, Switch, TextField } from '../../../ui'
import { generalText, type GeneralText } from './general-text'
import { devicesDataText } from './devices-data-text'
import { bytesText, joinDescription } from './general-model'
import { SettingsAdvanced, SettingsGroup, SettingsRow } from '../root/controls'
import { settingsText } from '../settings-text'
import './devices-data.css'

export interface StorageFactsProps {
  info: StorageInfoView | null
  text: GeneralText
}

export function StorageFacts({ info, text }: StorageFactsProps): ReactElement {
  if (!info) {
    return (
      <p className="settings-row__desc" data-testid="v3-data-location-loading">
        {text.loading}
      </p>
    )
  }
  const last = info.lastResult
  return (
    <div className="settings-data" data-testid="v3-data-location">
      <span className="settings-path" title={info.realDir}>
        {info.realDir} · {text.dataSize} {bytesText(info.bytes)}
      </span>
      {info.relocated ? (
        <span className="settings-row__desc">{text.devicesSyncConfigured.replace('{path}', info.agentDir)}</span>
      ) : null}
      {info.strandedBackup ? (
        <span className="settings-row__desc settings-row__desc--error" data-testid="v3-data-stranded">
          {text.dataStranded.replace('{path}', info.strandedBackup)}
        </span>
      ) : null}
      {info.pendingTarget ? (
        <span className="settings-row__desc" data-testid="v3-data-pending">
          {text.dataMovePending.replace('{path}', info.pendingTarget)}
        </span>
      ) : null}
      {last && !last.ok && last.error ? (
        <span className="settings-row__desc settings-row__desc--error">
          {text.dataLastFailed.replace('{error}', last.error)}
        </span>
      ) : null}
    </div>
  )
}

type DataScope = 'storage' | 'backup' | 'verify' | 'restore' | 'apply' | 'session'

interface DataMessage {
  scope: DataScope
  tone: 'info' | 'fail'
  text: string
}

function DataMessageLine({ message, scope }: { message: DataMessage | null; scope: DataScope }): ReactElement | null {
  if (!message || message.scope !== scope) return null
  return (
    <Notice tone={message.tone} compact className="dd-message">
      {message.text}
    </Notice>
  )
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function ipcReason(cause: unknown): string {
  return describe(cause).replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '')
}

function SubagentStorageLine(): ReactElement | null {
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

  if (!usage) return null
  return (
    <span className="settings-row__line" data-testid="v3-data-subagent-storage">
      {t('set.dataSubagentStorage', {
        used: bytesText(usage.recordBytes + usage.sessionBytes + usage.patchBytes),
        cap: bytesText(usage.maxBytes),
        count: usage.records,
        outputs: bytesText(usage.outputsBytes),
        outputsCap: bytesText(usage.outputsMaxBytes)
      })}
    </span>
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
      <SettingsRow
        settingId="data-attachments"
        label={t('pkg.attach')}
        description={
          <>
            {joinDescription([t('pkg.attachAuto'), size])}
          </>
        }
      >
        <Button variant="secondary" isDisabled={!usage?.files} onPress={() => setConfirming(true)} data-testid="v3-data-attachments-prune">
          {t('pkg.attachClean')}
        </Button>
      </SettingsRow>
      {note ? <Notice tone={note.tone} compact className="dd-message" data-testid="v3-data-attachments-note">{note.text}</Notice> : null}
      <ConfirmDialog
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
      </ConfirmDialog>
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
        <SettingsRow
          key={item.path}
          settingId="data-restore-incomplete"
          label={local.restoreIncompleteTitle}
          description={
            <span data-testid="v3-data-restore-incomplete">
              {local.restoreIncompleteDesc.replace('{path}', item.path).replace('{size}', bytesText(item.bytes))}
              {item.error ? <span className="settings-row__line settings-row__desc--error">{item.error}</span> : null}
            </span>
          }
        >
          <Button variant="secondary" onPress={() => void window.yan.revealPath(item.path)}>
            {generalText(lang).dataOpen}
          </Button>
          <Button variant="secondary" isDisabled={busy} data-testid="v3-data-restore-incomplete-trash" onPress={() => void trash(item.path)}>
            {local.restoreIncompleteTrash}
          </Button>
        </SettingsRow>
      ))}
      {note ? <Notice tone="fail" compact className="dd-message">{note}</Notice> : null}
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
    <>
      <SettingsRow
        settingId="data-old-copy"
        label={local.oldCopyTitle}
        description={<span data-testid="v3-data-old-copy">{local.oldCopyDesc.replace('{path}', oldCopy.path).replace('{size}', bytesText(oldCopy.bytes))}</span>}
      >
        <Button variant="secondary" data-testid="v3-data-old-copy-open" onPress={() => void window.yan.revealPath(oldCopy.path)}>
          {generalText(lang).dataOpen}
        </Button>
        <Button variant="secondary" isDisabled={busy} data-testid="v3-data-old-copy-trash" onPress={() => void trash()}>
          {local.oldCopyTrash}
        </Button>
      </SettingsRow>
      {note ? <Notice tone="fail" compact className="dd-message">{note}</Notice> : null}
    </>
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
          .replace('{partial}', item.partial ? local.dataAutoBackupPartial : '')
        return (
          <SettingsRow
            key={item.path}
            label={local.dataAutoBackupsTitle}
            description={desc}
          >
            <Button variant="secondary" isDisabled={busy} onPress={() => void window.yan.revealPath(item.path)}>
              {text.dataOpen}
            </Button>
            <Button variant="secondary" isDisabled={busy} onPress={() => onPreview(item.path)}>
              {local.dataAutoBackupPreview}
            </Button>
            <Button variant="secondary" isDisabled={busy} onPress={() => onApply(item.path)}>
              {local.dataAutoBackupApply}
            </Button>
            <Button variant="secondary" isDisabled={busy} onPress={() => void trash(item.path)}>
              {local.restoreIncompleteTrash}
            </Button>
          </SettingsRow>
        )
      })}
      {note ? <Notice tone="fail" compact className="dd-message">{note}</Notice> : null}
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

  return (
    <SettingsRow
      settingId="session-compress-archived"
      label={text.sessionCompress}
      description={
        compression && !compression.supported
          ? text.sessionCompressUnsupported
          : [
              text.sessionCompressDesc,
              compressing
                ? text.sessionCompressRunning
                : compression && compression.files > 0
                  ? text.sessionCompressSaved.replace('{n}', String(compression.files)).replace('{size}', `${Math.round(compression.savedBytes / 1_048_576)} MB`)
                  : compressEnabled && compression
                    ? text.sessionCompressNone
                    : ''
            ]
              .filter(Boolean)
              .join(lang === 'en-US' ? ' ' : '')
      }
    >
      <Switch
        aria-label={text.sessionCompress}
        isSelected={compressEnabled}
        isDisabled={!compression?.supported}
        onChange={(on) => {
          void patchSettings({ compressArchivedSessions: on }).then(() => { if (on) runCompression(true) }).catch(() => undefined)
        }}
        data-testid="v3-session-compress-archived"
      />
    </SettingsRow>
  )
}

export function DataSettings(): ReactElement {
  const { lang, t } = useI18n()
  const pruneHistory = useStore((s) => s.settings?.subagentHistoryPrune !== false)
  const patchSettings = useStore((s) => s.patchSettings)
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
    const off = window.yan.onPush?.((msg) => {
      if (msg.ch === 'backup-progress') setProgress(msg.payload)
    })
    return () => {
      off?.()
    }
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

  const summaryLine = (action: 'create' | 'verify' | 'restore' | 'apply'): ReactElement | null =>
    summary?.action === action ? (
      <>
        <br />
        <span data-testid="v3-data-backup-summary" role="status">
          {(action === 'restore' ? local.dataBackupRestored : action === 'apply' ? local.dataBackupApplied : text.dataBackupChecked).replace('{files}', String(summary.value.files)).replace('{size}', bytesText(summary.value.bytes))}
          {' · '}
          <span className="settings-path" title={summary.value.path}>
            {summary.value.path}
          </span>
        </span>
      </>
    ) : null

  const summaryNotes = (action: 'create' | 'verify' | 'restore' | 'apply'): ReactElement | null => {
    if (summary?.action !== action) return null
    const { skipped, changed, changedTotal } = summary.value
    if (!skipped?.length && !changed?.length) return null
    const changeLabel = (kind: 'modified' | 'removed' | 'added'): string => (kind === 'removed' ? ` (${local.backupRemoved})` : kind === 'added' ? ` (${local.backupAdded})` : '')
    return (
      <>
        {skipped?.length ? (
          <Notice tone="stall" compact className="dd-message" data-testid="v3-data-backup-skipped">
            {local.backupSkipped.replace('{parts}', skipped.map((item) => `${BACKUP_PART_LABELS[item.part][lang === 'en-US' ? 'en' : 'zh']} (${item.files}, ${bytesText(item.bytes)})`).join(' / '))}
          </Notice>
        ) : null}
        {changed?.length ? (
          <Notice tone="stall" compact className="dd-message" data-testid="v3-data-backup-changed">
            {local.backupChanged
              .replace('{count}', String(changedTotal ?? changed.length))
              .replace('{files}', changed.slice(0, 5).map((item) => `${item.path}${changeLabel(item.kind)}`).join(' / '))}
          </Notice>
        ) : null}
      </>
    )
  }

  const openSummary = (action: 'create' | 'verify' | 'restore' | 'apply'): ReactElement | null =>
    summary?.action === action ? (
      <Button variant="secondary" onPress={() => void window.yan.revealPath(summary.value.path)}>
        {text.dataOpen}
      </Button>
    ) : null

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

  return (
    <section className="settings-section" data-testid="v3-data-settings">
      <SettingsGroup title={labels.groupDataBackup}>
        {backupBusy || progress ? (
          <div className="dd-message" data-testid="v3-data-backup-progress" role="status">
            <span className="settings-row__desc">{progressDetail}</span>
            <ProgressBar
              aria-label={progressDetail}
              value={progressPercent ?? undefined}
              isIndeterminate={progressPercent === null}
              tone="run"
              className="about-update-progress"
            />
          </div>
        ) : null}
        <SettingsRow
          settingId="data-backup-create"
          label={text.dataBackupCreate}
          description={
            <>
              {text.dataBackupDesc}
              {summaryLine('create')}
            </>
          }
        >
          {openSummary('create')}
          <Button
            variant="secondary"
            isDisabled={busy !== null || (includeCreds && createPassphrase.length < 4)}
            data-testid="v3-data-backup-create"
            onPress={() => void backup('create')}
          >
            {busy === 'backup' ? text.dataBackupWorking : text.dataBackupCreateAction}
          </Button>
        </SettingsRow>
        <SettingsRow nested settingId="data-backup-creds" label={local.dataBackupIncludeCreds}>
          {includeCreds ? (
            <TextField
              aria-label={local.dataBackupPassphrasePlaceholder}
              placeholder={local.dataBackupPassphrasePlaceholder}
              type="password"
              value={createPassphrase}
              onChange={setCreatePassphrase}
              data-testid="v3-data-backup-passphrase"
            />
          ) : null}
          <Switch
            aria-label={local.dataBackupIncludeCreds}
            isSelected={includeCreds}
            onChange={(on) => {
              setIncludeCreds(on)
              if (!on) setCreatePassphrase('')
            }}
            data-testid="v3-data-backup-creds-toggle"
          />
        </SettingsRow>
        <DataMessageLine message={message} scope="backup" />
        {summaryNotes('create')}
        <SettingsRow
          settingId="data-backup-apply"
          label={local.dataBackupApply}
          description={<>{local.dataBackupApplyDesc}{summaryLine('apply')}</>}
        >
          {openSummary('apply')}
          {pendingApplyPath !== null ? (
            <>
              <TextField
                aria-label={local.dataBackupDecryptPlaceholder}
                placeholder={local.dataBackupDecryptPlaceholder}
                type="password"
                value={applyPassphrase}
                onChange={setApplyPassphrase}
                data-testid="v3-data-backup-apply-passphrase"
              />
              <Button
                variant="primary"
                isDisabled={busy !== null || !applyPassphrase}
                onPress={() => void backup('apply', { ...(pendingApplyPath ? { sourcePath: pendingApplyPath } : {}), passphrase: applyPassphrase })}
              >
                {local.dataBackupApplyAction}
              </Button>
              <Button
                variant="secondary"
                isDisabled={busy !== null}
                onPress={() => void backup('apply', { ...(pendingApplyPath ? { sourcePath: pendingApplyPath } : {}), skipCredentials: true })}
              >
                {local.dataBackupApplySkipCreds}
              </Button>
            </>
          ) : (
            <Button variant="secondary" isDisabled={busy !== null} data-testid="v3-data-backup-apply" onPress={() => void backup('apply')}>
              {busy === 'apply' ? text.dataBackupWorking : local.dataBackupApplyAction}
            </Button>
          )}
        </SettingsRow>
        <DataMessageLine message={message} scope="apply" />
        <SettingsRow
          settingId="data-backup-verify"
          label={text.dataBackupVerify}
          description={
            <>
              {local.dataBackupVerifyDesc}
              {summaryLine('verify')}
            </>
          }
        >
          {openSummary('verify')}
          <Button variant="secondary" isDisabled={busy !== null} data-testid="v3-data-backup-verify" onPress={() => void backup('verify')}>
            {busy === 'verify' ? text.dataBackupWorking : text.dataBackupVerifyAction}
          </Button>
        </SettingsRow>
        <DataMessageLine message={message} scope="verify" />
        {summaryNotes('verify')}
        <SettingsRow
          settingId="data-backup-restore"
          label={local.dataBackupRestore}
          description={<>{local.dataBackupRestoreDesc}{summaryLine('restore')}</>}
        >
          {openSummary('restore')}
          {summary?.action === 'restore' ? (
            <Button variant="secondary" isDisabled={busy !== null} data-testid="v3-data-backup-open-restored" onPress={() => void backup('open-restored')}>
              {local.dataBackupOpenRestored}
            </Button>
          ) : null}
          <Button variant="secondary" isDisabled={busy !== null} data-testid="v3-data-backup-restore" onPress={() => void backup('restore')}>
            {busy === 'restore' ? text.dataBackupWorking : text.dataBackupRestoreAction}
          </Button>
        </SettingsRow>
        <DataMessageLine message={message} scope="restore" />
        <AutoBackupsRows
          busy={busy !== null}
          onPreview={(path) => void backup('restore', { sourcePath: path })}
          onApply={(path) => void backup('apply', { sourcePath: path })}
        />
        <IncompleteRestoresRows reload={incompleteTick} />
      </SettingsGroup>

      <SettingsAdvanced label={labels.advanced} testId="v3-data-advanced">
        <SettingsGroup title={labels.groupDataStorage}>
          <SettingsRow
            settingId="data-location"
            label={text.dataLocation}
            description={<StorageFacts info={info} text={text} />}
          >
            {info ? (
              <Button variant="secondary" onPress={() => void window.yan.revealPath(info.realDir)}>
                {text.dataOpen}
              </Button>
            ) : null}
          </SettingsRow>
          <SettingsRow
            settingId="data-move"
            label={text.dataMove}
            description={
              <>
                {info && !info.movable ? text.dataNotMovable : local.dataMoveDesc}
                {target ? <span className="settings-row__line">{text.dataTarget.replace('{path}', target)}</span> : null}
              </>
            }
          >
            {info?.pendingTarget ? (
              <Button variant="secondary" isDisabled={busy !== null} data-testid="v3-data-move-cancel" onPress={() => void cancelMove()}>
                {t('set.dataCancelScheduledMove')}
              </Button>
            ) : canMove && target ? (
              <>
                <Button variant="secondary" isDisabled={busy !== null} onPress={() => setTarget(null)}>
                  {text.cancel}
                </Button>
                <Button variant="primary" isDisabled={busy !== null} data-testid="v3-data-move-confirm" onPress={() => void move()}>
                  {busy === 'storage' ? text.dataMoving : text.dataMoveConfirm}
                </Button>
              </>
            ) : canMove ? (
              <Button variant="secondary" data-testid="v3-data-move" onPress={() => void pick()}>
                {text.dataMove}
              </Button>
            ) : null}
          </SettingsRow>
          <DataMessageLine message={message} scope="storage" />
          <OldCopyRow info={info} onChanged={loadInfo} />
          <SettingsRow
            settingId="data-subagent-prune"
            label={t('set.dataSubagentPrune')}
            description={
              <>
                {t('set.dataSubagentPruneDesc')}
                <SubagentStorageLine />
              </>
            }
          >
            <Switch
              aria-label={t('set.dataSubagentPrune')}
              isSelected={pruneHistory}
              onChange={(on) => void patchSettings({ subagentHistoryPrune: on })}
              data-testid="v3-data-subagent-prune"
            />
          </SettingsRow>
          <ArchivedCompressionRow />
          <AttachmentsRow />
        </SettingsGroup>

        <SettingsGroup title={local.sessionTransfer}>
          <SettingsRow settingId="data-session-export" label={local.exportSession} description={local.dataExportDesc}>
            <Button
              variant="secondary"
              isDisabled={busy !== null || !session?.sessionId}
              data-testid="v3-data-export"
              onPress={() => void exportSession()}
            >
              {busy === 'session' ? local.exporting : text.dataSessionExportAction}
            </Button>
          </SettingsRow>
          <SettingsRow settingId="data-session-import" label={local.importSession} description={local.dataImportDesc}>
            <Button variant="secondary" isDisabled={busy !== null} data-testid="v3-data-import" onPress={() => void importSession()}>
              {busy === 'import' ? local.importing : text.dataSessionImportAction}
            </Button>
          </SettingsRow>
          <DataMessageLine message={message} scope="session" />
        </SettingsGroup>
      </SettingsAdvanced>
    </section>
  )
}
