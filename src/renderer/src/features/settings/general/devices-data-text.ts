import { defineLabels } from '../../../i18n/define-labels'
import type { Lang } from '../../../i18n'

export type DevicesDataText = typeof ZH

const [ZH, EN] = defineLabels({
  viaDirect: ['直连', 'Direct'],
  viaRelay: ['加密通道', 'Encrypted'],
  pairRelayWaiting: ['中继未连接，暂不能经中继配对。', 'Relay not connected yet; relay pairing is unavailable.'],
  online: ['在线', 'Online'],
  network: ['网络', 'Network'],
  relayNeedsUrl: ['需先填写中继地址。', 'Enter a relay address first.'],
  relayUrlDesc: ['自建或可信的中继地址，以 https:// 开头。', 'A relay you host or trust, starting with https://.'],
  dataBackupVerifyDesc: ['检查备份包是否完整，不会恢复数据。', 'Check a backup is intact; nothing is restored.'],
  dataBackupRestore: ['恢复备份', 'Restore backup'],
  dataBackupRestoreDesc: ['恢复到新的独立目录，不覆盖当前数据；新窗口需重新登录，远程访问关闭。',
    'Restores to a new folder, current data untouched; the new window needs sign-in and has remote access off.'],
  dataBackupRestored: ['已恢复 {files} 个文件 · {size}', 'Restored {files} files · {size}'],
  dataBackupOpenRestored: ['打开恢复的数据', 'Open restored data'],
  backupSkipped: ['内容超过备份上限，已跳过：{parts}', 'Over the backup limit, skipped: {parts}'],
  backupChanged: ['备份期间有 {count} 个文件发生变化：{files}。变化的文件按最后一次读到的内容记录，删除或新建的未收录。',
    '{count} file(s) changed during the backup: {files}. Changed files are recorded as last read; removed or newly created files are not included.'],
  backupRemoved: ['已移除', 'removed'],
  backupAdded: ['新建，未收录', 'created, not included'],
  restoreIncompleteTitle: ['未完成的恢复目录', 'Incomplete restore folder'],
  restoreIncompleteDesc: ['上次恢复没有完成，留下了不能使用的半成品：{path}（{size}）。备份本身没有受影响。',
    'The last restore did not finish and left an unusable partial folder: {path} ({size}). The backup itself is unaffected.'],
  restoreIncompleteTrash: ['移到回收站', 'Move to Recycle Bin'],
  restoreIncompleteFailed: ['无法移到回收站：{error}', 'Could not move it to the Recycle Bin: {error}'],
  oldCopyTitle: ['迁移前的旧数据', 'Data from before the move'],
  oldCopyDesc: ['迁移成功后旧数据完整保留在 {path}（{size}），确认新位置一切正常后可移到回收站释放空间。',
    'After the move the old data was kept in full at {path} ({size}). Once the new location works, move it to the Recycle Bin to free the space.'],
  oldCopyTrash: ['移到回收站', 'Move to Recycle Bin'],
  oldCopyFailed: ['无法移到回收站：{error}', 'Could not move it to the Recycle Bin: {error}'],
  dataMoveDesc: ['完成后自动重启。', 'Restarts when done.'],
  dataExportDesc: ['导出为会话包，在另一台电脑导入。', 'Export a session bundle and import it on another computer.'],
  dataImportDesc: ['选择一个会话包和它的工作目录，导入为新会话。', 'Pick a session bundle and a working folder for it, then import it as a new session.'],
  sessionTransfer: ['会话导入导出', 'Session export and import'],
  exportSession: ['导出当前会话', 'Export current session'],
  importSession: ['导入会话包', 'Import session bundle'],
  exporting: ['正在导出', 'Exporting'],
  importing: ['正在导入', 'Importing'],
  exportDone: ['已导出到 {path}', 'Exported to {path}'],
  importDone: ['已导入为新会话 {id}', 'Imported as new session {id}'],
  transferFailed: ['操作失败', 'Operation failed']
})

export function devicesDataText(lang: Lang): DevicesDataText {
  return lang === 'en-US' ? EN : ZH
}
