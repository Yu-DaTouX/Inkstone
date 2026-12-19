import type { SettingsSearchEntry } from './search-model'
import { CAPABILITIES_SEARCH_ENTRIES } from './entries-capabilities'
import { DATA_SEARCH_ENTRIES } from './entries-data'
import { GENERAL_SEARCH_ENTRIES } from './entries-general'
import { MODELS_SEARCH_ENTRIES } from './entries-models'

// 个人主页不在设置侧栏里，选中后关掉设置跳过去
export const USAGE_SEARCH_ENTRY: SettingsSearchEntry = {
  id: 'usage-profile',
  section: 'usage',
  zh: '用量与费用',
  en: 'Usage & cost',
  keywords: ['用量', '费用', '花费', '花了多少', '多少钱', '账单', 'Token', '个人主页', '统计', '分享', 'usage', 'cost', 'spend', 'bill', 'profile', 'tokens']
}

export const SETTINGS_SEARCH_ENTRIES: readonly SettingsSearchEntry[] = [
  USAGE_SEARCH_ENTRY,
  ...MODELS_SEARCH_ENTRIES,
  ...GENERAL_SEARCH_ENTRIES,
  ...CAPABILITIES_SEARCH_ENTRIES,
  ...DATA_SEARCH_ENTRIES
]
