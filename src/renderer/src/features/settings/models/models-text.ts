import { useI18n } from '../../../i18n'
import { defineLabels } from '../../../i18n/define-labels'

export type ModelsTextKey = keyof typeof EN

const [ZH, EN] = defineLabels({
  title: ['模型与服务', 'Models & services'],
  stateLoginable: ['可登录', 'Can sign in'],
  stateUnknown: ['状态未知', 'Status unknown'],
  removeTitle: ['移除凭证？', 'Remove credential?'],
  removeBody: ['将移除该服务商的本机凭证；相关模型需重新登录后才可用。', 'Removes this provider’s local credential; sign in again to use its models.'],
  removeConfirm: ['移除', 'Remove'],
  envActive: ['正在使用环境变量里的 key；在此添加后优先用应用内 key。', 'Using the environment key; an in-app key here takes priority.'],
  envShadowed: ['正在使用应用内 key，环境变量被忽略。', 'Using the in-app key; the environment key is ignored.'],
  showAllKeys: ['显示未配置的服务商（{n}）', 'Show unconfigured providers ({n})'],
  hideAllKeys: ['收起未配置的服务商', 'Hide unconfigured providers'],
  noAuthInfo: ['读不到凭证时，服务商按未登录显示。', 'Providers show as signed out when no credential is found.'],
  pickerRecent: ['最近使用', 'Recently used'],
  pickerPriceHint: ['每百万 token 的输入 / 输出价（美元）', 'Input / output price per million tokens (USD)'],
  pickerFavoriteCurrent: ['收藏当前模型', 'Favorite current model'],
  pickerUnfavoriteCurrent: ['取消收藏当前模型', 'Unfavorite current model'],
  addKey: ["添加 Key", "Add key"],
  credentialFile: ["凭证位置", "Credential file"],
  keyLabelPlaceholder: ["备注（可选）", "Label (optional)"],
  keyList: ["已保存的 key", "Saved keys"],
  keyCurrent: ["当前", "Current"],
  keyUse: ["使用", "Use"],
  keyRename: ["改备注", "Rename"],
  keyDelete: ["移除", "Remove"],
  keyDeleteConfirm: ["确认移除", "Confirm remove"],
  keySwitched: ["已切换到「{label}」，空闲后生效", "Switched to “{label}”; applies once idle"],
  accountFailover: ["额度用完时自动换号", "Switch accounts when quota runs out"],
  accountFailoverDesc: ["换到同服务商还有额度的账号，所有会话一起换。", "Switch to another account of the same provider, in all sessions."],
  keyFailover: ["Key 失效时自动切换", "Switch keys when one stops working"],
  keyFailoverDesc: ["Key 无效或没额度时换下一个，限流不切。", "Use the next key when one is invalid or out of credit; not for rate limits."],
  removeBodyMany: ["将移除该服务商保存的全部 {n} 个 key；相关模型需重新配置后才可用。", "Removes all {n} saved keys for this provider; set a key again to use its models."],
  addAccount: ['添加账号', 'Add account'],
  accountList: ['已保存的 {provider} 账号', 'Saved {provider} accounts'],
  removeBodyAccounts: ['将移除本机全部 {n} 个订阅账号和 {keys} 个 key。', 'Removes all {n} subscription accounts and {keys} keys saved locally.'],
  pickerHidden: ['已隐藏的模型 · {n}', 'Hidden models · {n}'],
  pickerHide: ['在选择器中隐藏', 'Hide from picker'],
  pickerShow: ['恢复显示', 'Show in picker'],
  pickerManage: ['管理显示的模型', 'Manage shown models'],
  pickerHiddenTag: ['已隐藏', 'Hidden'],
  pickerUnhidden: ['已收藏并恢复显示 {name}', 'Favorited and showing {name} again'],
  visTitle: ['选择器里的模型', 'Models in the picker'],
  visDesc: ['只影响列表，不删配置或凭证。', 'Only the list changes; config and credentials stay.'],
  visFilter: ['筛选模型', 'Filter models'],
  visCount: ['{n} 个模型', '{n} models'],
  visCountShown: ['显示 {n}/{total} 个模型', '{n}/{total} models shown'],
  visCountFav: ['{n} 个收藏', '{n} favorites'],
  visCountHidden: ['{n} 个已隐藏', '{n} hidden'],
  visShowAll: ['全部显示', 'Show all'],
  visHideAll: ['全部隐藏', 'Hide all'],
  visEmpty: ['没有匹配的模型', 'No models match'],
  visNoModels: ['还没有读到可用模型', 'No models reported yet'],
  visToggle: ['在选择器中显示 {name}', 'Show {name} in the model picker'],
  visGroupHidden: ['已隐藏', 'Hidden from picker'],
  statusReady: ['可用', 'ready'],
  vaultError: ['已保存的账号或 Key 读取失败（凭据文件已加密但解不开）。当前登录不受影响；按下面的说明处理：', 'Saved accounts or keys could not be read (the encrypted credentials file cannot be decrypted). Your current sign-in still works; see below:'],
  backupsFound: ['加密前留下的明文凭据备份：{n} 份。', 'Plaintext credential backups left from before encryption: {n}.'],
  backupsDelete: ['删除明文备份', 'Delete plaintext backups'],
  backupsTitle: ['删除明文备份？', 'Delete plaintext backups?'],
  backupsBody: [
    '彻底删除 {n} 份明文备份，不进回收站，无法恢复。加密后的凭据文件不受影响；之后如果它们解不开，就只能重新登录或重新填写。',
    'Permanently delete {n} plaintext backups. They do not go to the Recycle Bin and cannot be recovered. The encrypted credential files are not touched; if they ever cannot be decrypted, you will have to sign in or enter the keys again.',
  ],
  backupsDone: ['已彻底删除 {n} 份明文备份（没有进回收站）。', 'Permanently deleted {n} plaintext backups (not moved to the Recycle Bin).'],
  backupsFailed: ['有 {n} 份明文备份没能删除，详情见同目录的 credential-vault.log。', '{n} plaintext backups could not be deleted; see credential-vault.log in the same folder.'],
  backupsSkipped: ['另有 {n} 份没删：对应的凭据文件此刻缺失、读不出、解不开或不是有效内容，备份可能是恢复它们的唯一途径。', '{n} more were kept: their credential files are missing, unreadable, undecryptable or invalid right now, and the backups may be the only way to recover them.']
})

export function modelsText(lang: string, key: ModelsTextKey): string {
  return (lang === 'en-US' ? EN : ZH)[key]
}

export function useModelsText(): (key: ModelsTextKey) => string {
  const { lang } = useI18n()
  return (key) => modelsText(lang, key)
}
