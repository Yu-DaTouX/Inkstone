import { app, dialog, shell, type BrowserWindow } from 'electron'
import { rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { IpcRegistrar } from './registrar'
import { BackupTooLargeError, autoBackupRoot, createDataBackup, inside, listAutoBackups, verifyDataBackup } from '../data-backup'
import { restoreDataBackup } from '../data-restore'
import { forgetIncompleteRestore, listIncompleteRestores, registerIncompleteRestore, trashIncompleteRestore, writeIncompleteMarker } from '../restore-incomplete'
import { cancelStorageMove, scheduleStorageMove, storageInfo, storageMovable, storageSize } from '../storage-move'
import { launchRestoredData } from '../data-restore-launch'
import { getSettings } from '../settings'
import { askSkipLargeParts } from '../backup-skip-prompt'
import { cancelCoreRestore, scheduleCoreRestore } from '../core-restore'
import { logMainEvent } from '../main-log'
import { SESSIONS_DIR } from '../sessions'
import { AUTO_BACKUPS_DIR, INKSTONE_ROOT, PI_AGENT_DIR, YAN_DIR } from '../paths'
import { isRestoredReadonly, restoredReadonlyMessage } from '../restored-readonly'
import { readCredentialFile, writeCredentialFile } from '../credential-vault'
import type { BackupAction, BackupActionOptions, BackupProgress, BackupResult, BackupSummary } from '../../shared/data-backup'
import { pick } from '../../shared/ui-lang'

async function createWithSkipPrompt(
  win: BrowserWindow,
  parent: string,
  passphrase?: string,
  onProgress?: (progress: Omit<BackupProgress, 'action'>) => void
): Promise<BackupSummary | null> {
  const base = {
    piAgent: PI_AGENT_DIR,
    ...(passphrase ? { credentialPassphrase: passphrase, readVault: readCredentialFile } : {}),
    ...(onProgress ? { onProgress } : {})
  }
  try {
    return await createDataBackup(parent, SESSIONS_DIR, YAN_DIR, base)
  } catch (error) {
    if (!(error instanceof BackupTooLargeError)) throw error
    const skip = await askSkipLargeParts(win, error.info)
    return skip ? await createDataBackup(parent, SESSIONS_DIR, YAN_DIR, { ...base, skipParts: skip }) : null
  }
}

export function registerWorkspaceDataIpc(
  ipc: IpcRegistrar,
  window: () => BrowserWindow | null,
  requestRelaunch?: () => Promise<{ action: string }>,
  onProgress?: (progress: BackupProgress | null) => void
): void {
  let busy = false
  let restored: BackupSummary | null = null
  const incompleteRegistry = join(YAN_DIR, 'incomplete-restores.json')
  const autoBackupRoots = (): string[] => {
    const roots = [AUTO_BACKUPS_DIR]
    try {
      roots.push(autoBackupRoot(app.getPath('userData')))
    } catch {
    }
    return roots
  }

  ipc.handle('yan:backup:incomplete', async () => {
    const entries = await listIncompleteRestores(incompleteRegistry)
    return Promise.all(entries.map(async (item) => ({ ...item, bytes: await storageSize(item.path) })))
  })
  ipc.handle('yan:backup:incompleteTrash', async (path: string) => {
    try {
      const done = await trashIncompleteRestore(incompleteRegistry, String(path ?? ''), (target) => shell.trashItem(target))
      return done ? { ok: true } : { ok: false, error: 'Not a recorded incomplete restore' }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  })
  ipc.handle('yan:backup:autoList', async () => listAutoBackups(autoBackupRoots()))
  ipc.handle('yan:backup:autoTrash', async (path: string) => {
    try {
      const target = resolve(String(path ?? ''))
      const allowed = autoBackupRoots().some((root) => inside(resolve(root), target) && resolve(root).toLowerCase() !== target.toLowerCase())
      if (!allowed) return { ok: false, error: 'Not a recorded auto-backup folder' }
      await shell.trashItem(target)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  })
  ipc.handle('yan:backup:autoRestoreCore', async (path: string): Promise<{ ok: boolean; cancelled?: boolean; error?: string }> => {
    if (busy) return { ok: false, error: pick('已有备份或恢复任务正在进行中，请等待当前任务完成', 'A backup or restore operation is already running') }
    const win = window()
    if (!win) return { ok: false, cancelled: true }
    if (isRestoredReadonly()) return { ok: false, error: restoredReadonlyMessage() }
    const target = resolve(String(path ?? ''))
    if (!autoBackupRoots().some((root) => inside(resolve(root), target) && resolve(root).toLowerCase() !== target.toLowerCase())) return { ok: false, error: 'Not a recorded auto-backup folder' }
    busy = true
    const stateDir = app.getPath('userData')
    try {
      const answer = await dialog.showMessageBox(win, {
        type: 'question',
        title: pick('恢复设置', 'Restore settings'),
        message: pick('用这份自动备份恢复设置并重启？', 'Restore settings from this automatic backup and restart?'),
        detail: pick(
          '会把备份里的设置、模型与 MCP 配置、会话布局和标题等文件写回当前数据，会话记录和附件不变。被覆盖的当前文件会先另存到自动备份目录下的 Inkstone-core-replaced 文件夹。',
          'Settings, model and MCP configuration, session layout and titles from the backup are written back to your current data. Session records and attachments are not changed. Files being replaced are first saved to an Inkstone-core-replaced folder in the automatic backup directory.'
        ),
        buttons: [pick('恢复并重启', 'Restore and restart'), pick('取消', 'Cancel')],
        defaultId: 1,
        cancelId: 1,
        noLink: true
      })
      if (answer.response !== 0) return { ok: false, cancelled: true }
      await scheduleCoreRestore(stateDir, target, { yan: YAN_DIR, piAgent: PI_AGENT_DIR })
      if (!requestRelaunch) return { ok: true }
      const exit = await requestRelaunch()
      if (exit.action === 'cancelled') {
        await cancelCoreRestore(stateDir)
        return { ok: false, error: pick('仍有会话在运行，已取消恢复', 'Tasks are still running; the restore was canceled') }
      }
      return { ok: true }
    } catch (e) {
      await cancelCoreRestore(stateDir).catch(() => undefined)
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    } finally {
      busy = false
    }
  })

  ipc.handle('yan:backup', async (action: BackupAction, options: BackupActionOptions = {}): Promise<BackupResult> => {
    if (busy) return { ok: false, error: pick('已有备份或恢复任务正在进行中，请等待当前任务完成', 'A backup or restore operation is already running') }
    const win = window()
    if (!win || !['create', 'verify', 'restore', 'open-restored', 'apply'].includes(action)) return { ok: false, cancelled: true }
    busy = true
    const report = (progress: Omit<BackupProgress, 'action'>): void => {
      onProgress?.({ action, ...progress })
    }
    try {
      if (action === 'open-restored') {
        if (!restored) return { ok: false, error: 'Restore a backup before opening its data' }
        const executable = process.env.PORTABLE_EXECUTABLE_FILE?.trim() || process.execPath
        await launchRestoredData(restored.path, executable, app.isPackaged ? undefined : app.getAppPath())
        return { ok: true, summary: restored }
      }

      const en = (await getSettings()).lang === 'en-US'
      if (action === 'apply' && isRestoredReadonly()) {
        return { ok: false, error: restoredReadonlyMessage() }
      }

      let pickedSource = typeof options?.sourcePath === 'string' && options.sourcePath.trim() ? resolve(options.sourcePath.trim()) : undefined
      if (!pickedSource) {
        const selected = await dialog.showOpenDialog(win, {
          title: action === 'create' ? (en ? 'Choose where to save the backup' : '选择备份保存位置') : (en ? 'Choose a backup folder' : '选择备份文件夹'),
          properties: action === 'create' ? ['openDirectory', 'createDirectory'] : ['openDirectory']
        })
        if (selected.canceled || !selected.filePaths[0]) return { ok: false, cancelled: true }
        pickedSource = selected.filePaths[0]
      }

      if (action === 'restore') {
        const checked = await verifyDataBackup(pickedSource, report)
        onProgress?.(null)
        const confirmation = await dialog.showMessageBox(win, {
          type: 'question',
          title: en ? 'Preview backup in a read-only folder' : '恢复到只读预览目录',
          message: en ? 'Restore this backup to a separate read-only folder?' : '将这份备份恢复到独立目录以只读查看？',
          detail: en
            ? `${checked.files} files. Choose a parent folder next. Inkstone creates a separate copy without changing your active data. The preview window is strictly read-only (you cannot send messages or sign in). To switch or migrate to this backup, use "Apply / Migrate" instead.`
            : `${checked.files} 个文件。接下来选择存放位置，砚会新建独立副本，不改动当前数据。打开后的预览窗口为严格只读（不能发消息或登录）。如需换机导入或回滚切换，请改用「换机导入 / 应用备份」。`,
          buttons: en ? ['Restore preview', 'Cancel'] : ['恢复只读副本', '取消'],
          defaultId: 1,
          cancelId: 1,
          noLink: true
        })
        if (confirmation.response !== 0) return { ok: false, cancelled: true }
        const target = await dialog.showOpenDialog(win, {
          title: en ? 'Choose where to create the restored preview folder' : '选择只读副本的存放位置',
          properties: ['openDirectory', 'createDirectory']
        })
        if (target.canceled || !target.filePaths[0]) return { ok: false, cancelled: true }
        restored = await restoreDataBackup(checked.path, target.filePaths[0], [INKSTONE_ROOT, PI_AGENT_DIR, SESSIONS_DIR, YAN_DIR], {
          mode: 'preview',
          onProgress: report,
          started: (path) => registerIncompleteRestore(incompleteRegistry, path),
          finished: (path) => forgetIncompleteRestore(incompleteRegistry, path),
          warn: (message) => logMainEvent('restore', message)
        })
        const damaged = restored.damagedRecords ?? []
        if (damaged.length) {
          const listed = damaged.map((item) => `${item.path}: ${item.lines.join(', ')}${item.total > item.lines.length ? ` (+${item.total - item.lines.length})` : ''}`).join('\n')
          await dialog.showMessageBox(win, {
            type: 'warning',
            title: en ? 'Some session records were damaged' : '部分会话记录已损坏',
            message: en
              ? `${damaged.length} session file(s) contain records that could not be read. Everything else was restored.`
              : `${damaged.length} 个会话文件里有无法读取的记录，其余内容已全部恢复。`,
            detail: en
              ? `The damaged lines are kept unchanged in the restored copy and are skipped when the session opens. The backup itself was not modified. Details are in restored.json.\n\n${listed}`
              : `损坏的行已原样保留在恢复副本里，打开会话时会跳过；原备份未被修改。明细写在 restored.json。\n\n${listed}`,
            buttons: [en ? 'OK' : '知道了'],
            noLink: true
          })
        }
        return { ok: true, summary: restored }
      }

      if (action === 'apply') {
        const checked = await verifyDataBackup(pickedSource, report)
        onProgress?.(null)
        if (checked.hasCredentials && !options?.passphrase && !options?.skipCredentials) {
          return { ok: false, error: 'NEED_PASSPHRASE', path: checked.path }
        }
        if (!storageMovable()) {
          const target = await dialog.showOpenDialog(win, {
            title: en ? 'Choose where to write the migrated data folder' : '选择导出的换机数据存放位置',
            properties: ['openDirectory', 'createDirectory']
          })
          if (target.canceled || !target.filePaths[0]) return { ok: false, cancelled: true }
          const applied = await restoreDataBackup(checked.path, target.filePaths[0], [INKSTONE_ROOT, PI_AGENT_DIR, SESSIONS_DIR, YAN_DIR], {
            mode: 'apply',
            onProgress: report,
            ...(options?.passphrase ? { passphrase: options.passphrase, writeVault: (file, content) => writeCredentialFile(file, content) } : {}),
            started: (path) => registerIncompleteRestore(incompleteRegistry, path),
            finished: (path) => forgetIncompleteRestore(incompleteRegistry, path),
            warn: (message) => logMainEvent('apply-backup', message)
          })
          return { ok: true, summary: applied }
        }
        const confirmation = await dialog.showMessageBox(win, {
          type: 'question',
          title: en ? 'Apply backup and restart' : '应用此备份并重启',
          message: en ? 'Switch Inkstone to this backup?' : '将砚切换到这份备份的数据？',
          detail: en
            ? `${checked.files} files${checked.hasCredentials && options?.passphrase ? ' (including decrypted credentials)' : ''}. Your current active data folder stays intact on disk as a fallback. Inkstone will prepare the new data folder and restart.`
            : `${checked.files} 个文件${checked.hasCredentials && options?.passphrase ? '（含口令解密的登录凭据）' : ''}。你当前的活跃数据目录会原样保留在磁盘上作为退路。砚将还原到同盘独立目录并重启切换生效。`,
          buttons: en ? ['Apply & Restart', 'Cancel'] : ['应用并重启', '取消'],
          defaultId: 1,
          cancelId: 1,
          noLink: true
        })
        if (confirmation.response !== 0) return { ok: false, cancelled: true }
        const applyParent = dirname(resolve(INKSTONE_ROOT))
        const startedAt = new Date().toISOString()
        let createdPath: string | null = null
        const samePath = (a: string, b: string): boolean => {
          const left = resolve(a)
          const right = resolve(b)
          return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
        }
        const isCreatedAppliedDir = (target: string): boolean => {
          if (!createdPath || !samePath(target, createdPath)) return false
          const resolvedTarget = resolve(target)
          const resolvedParent = resolve(applyParent)
          if (!inside(resolvedParent, resolvedTarget) || samePath(resolvedParent, resolvedTarget)) return false
          if (!samePath(dirname(resolvedTarget), resolvedParent)) return false
          if ([INKSTONE_ROOT, PI_AGENT_DIR, YAN_DIR, SESSIONS_DIR].some((root) => samePath(resolvedTarget, root))) return false
          return true
        }
        const applied = await restoreDataBackup(checked.path, applyParent, [INKSTONE_ROOT, PI_AGENT_DIR, SESSIONS_DIR, YAN_DIR], {
          mode: 'apply',
          onProgress: report,
          ...(options?.passphrase ? { passphrase: options.passphrase, writeVault: (file, content) => writeCredentialFile(file, content) } : {}),
          started: async (path) => {
            createdPath = path
            await registerIncompleteRestore(incompleteRegistry, path)
          },
          warn: (message) => logMainEvent('apply-backup', message)
        })
        const cleanupApplied = async (baseError: string): Promise<BackupResult> => {
          let removeError: string | null = null
          const matched = isCreatedAppliedDir(applied.path)
          if (!matched) {
            removeError = en
              ? 'Restored folder path did not match the folder created for this run'
              : '待清理路径与本次创建的还原目录不一致，已跳过删除'
          } else {
            try {
              await rm(applied.path, { recursive: true, force: true })
            } catch (err) {
              removeError = err instanceof Error ? err.message : String(err)
            }
          }
          if (!removeError) {
            await forgetIncompleteRestore(incompleteRegistry, applied.path).catch(() => undefined)
            return { ok: false, error: baseError }
          }
          // 删不掉时在本次创建的目录上补写未完成标记并保留记录，方便后续清理
          const tracked = matched ? applied.path : createdPath
          if (tracked && isCreatedAppliedDir(tracked)) {
            await writeIncompleteMarker(tracked, { source: checked.path, startedAt, error: `${baseError} (${removeError})` }).catch(() => undefined)
            await registerIncompleteRestore(incompleteRegistry, tracked).catch(() => undefined)
          }
          const detail = en
            ? `${baseError}\nCould not delete restored folder (${removeError}): ${applied.path}`
            : `${baseError}\n无法删除刚还原的目录（${removeError}）：${applied.path}`
          return { ok: false, error: detail }
        }
        let scheduled = false
        let failure: string | undefined
        try {
          const result = await scheduleStorageMove(applied.path, { mode: 'attach' })
          scheduled = result.ok
          if (!scheduled) {
            failure = result.error || (en ? 'Failed to schedule data switch' : '安排数据切换失败')
          } else if (requestRelaunch && (await requestRelaunch()).action === 'cancelled') {
            failure = en ? 'Tasks are still running; switching was canceled' : '仍有会话在运行，已取消重启切换'
          }
        } catch (err) {
          failure = err instanceof Error ? err.message : String(err)
        }
        if (failure !== undefined) {
          const pending = scheduled && storageInfo().pendingTarget
          if (pending && samePath(pending, applied.path)) cancelStorageMove()
          return await cleanupApplied(failure)
        }
        await forgetIncompleteRestore(incompleteRegistry, applied.path).catch(() => undefined)
        return { ok: true, summary: applied }
      }

      if (action === 'create') {
        const created = await createWithSkipPrompt(win, pickedSource, options?.passphrase, report)
        return created ? { ok: true, summary: created } : { ok: false, cancelled: true }
      }
      return { ok: true, summary: await verifyDataBackup(pickedSource, report) }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    } finally {
      onProgress?.(null)
      busy = false
    }
  })
}
