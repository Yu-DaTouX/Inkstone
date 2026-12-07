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
  dataBackupIncludeCreds: ['同时加密打包登录凭据与 API Key（换机推荐）', 'Include encrypted logins & API keys (recommended for moving PCs)'],
  dataBackupPassphrasePlaceholder: ['设置加密口令（至少 4 位）', 'Set passphrase (min 4 chars)'],
  dataBackupDecryptPlaceholder: ['输入备份加密口令', 'Enter backup passphrase'],
  dataBackupApply: ['换机导入 / 应用备份', 'Migrate / apply backup'],
  dataBackupApplyDesc: ['把完整备份应用为当前活跃数据并重启（原数据完整保留在磁盘上，可随时回退）。', 'Apply a full backup as active data and restart (current data is kept intact on disk).'],
  dataBackupApplyAction: ['导入并重启', 'Apply & restart'],
  dataBackupApplySkipCreds: ['跳过凭据继续导入', 'Import without credentials'],
  dataBackupApplyCredHint: ['该备份含口令加密的登录凭据，请输入口令以还原账号与 API Key，或选择跳过凭据。', 'This backup includes encrypted credentials. Enter the passphrase to restore logins & API keys, or skip credentials.'],
  dataBackupApplied: ['已还原 {files} 个文件 · {size}', 'Applied {files} files · {size}'],
  dataAutoBackupsTitle: ['更新前自动备份', 'Pre-update automatic backups'],
  dataAutoBackupsDesc: ['{date} · {files} 个文件 · {size}{partial}', '{date} · {files} files · {size}{partial}'],
  dataAutoBackupPartial: ['（部分跳过）', ' (partial)'],
  dataAutoBackupPreview: ['只读查看', 'Preview'],
  dataAutoBackupApply: ['回滚应用', 'Roll back'],
  dataBackupRestore: ['只读恢复预览', 'Read-only preview restore'],
  dataBackupRestoreDesc: ['恢复到新的独立目录，不覆盖当前数据；新窗口为严格只读预览（不能发消息或修改登录）。',
    'Restores to a separate folder without touching current data; the preview window is strictly read-only.'],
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
