import './lib/test-isolate.mjs'
import { createCountingAssertions } from './lib/test-report.mjs'
import { fileURLToPath } from 'node:url'
import { importTestBundle } from './lib/test-bundle.mjs'

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url))

async function loadTs(rel) {
  return importTestBundle({ entryPoints: [here(rel)] })
}

const { ok, count: checks } = createCountingAssertions("✓ ")

const search = await loadTs('../src/renderer/src/features/settings/search/search-model.ts')
const entries = await loadTs('../src/renderer/src/features/settings/search/entries.ts')

const sectionLabel = (section) => section
const ids = (hits) => hits.map((hit) => hit.id)
const { SETTINGS_SEARCH_ENTRIES } = entries
const fixture = [
  { id: 'theme', section: 'appearance', zh: '主题', en: 'Theme', keywords: ['暗色', 'dark'] },
  { id: 'language', section: 'appearance', zh: '语言', en: 'Language', keywords: ['English', 'lang'] },
  { id: 'compact-at', section: 'session', zh: '自动压缩上限', en: 'Auto-compaction limit', keywords: ['阈值', 'threshold'] }
]

ok(search.matchSettings(fixture, '', 'zh-CN', sectionLabel).length === 0, '空查询不返回结果')
ok(search.matchSettings(fixture, '   ', 'zh-CN', sectionLabel).length === 0, '纯空白查询不返回结果')
ok(ids(search.matchSettings(fixture, '主题', 'zh-CN', sectionLabel)).join() === 'theme', '中文界面按中文名命中')
ok(ids(search.matchSettings(fixture, 'Theme', 'zh-CN', sectionLabel)).join() === 'theme', '中文界面回退到英文名')
ok(ids(search.matchSettings(fixture, '语言', 'en-US', sectionLabel)).join() === 'language', '英文界面回退到中文名')
ok(ids(search.matchSettings(fixture, 'dark', 'en-US', sectionLabel)).join() === 'theme', '关键词命中')
ok(ids(search.matchSettings(fixture, '  auto  ', 'en-US', sectionLabel)).join() === 'compact-at', '忽略大小写与首尾空白')
ok(ids(search.matchSettings(fixture, 'appear', 'en-US', sectionLabel)).join() === 'theme,language', '分区名命中时按原顺序返回')
ok(search.matchSettings(fixture, 'nonsense', 'en-US', sectionLabel).length === 0, '无匹配返回空')

const ranked = search.matchSettings(fixture, '语言', 'zh-CN', (section) => (section === 'appearance' ? '语言与外观' : section))
ok(ids(ranked)[0] === 'language', '精确名排在分区名之前')
ok(search.matchSettings(fixture, 'o', 'en-US', sectionLabel, 1).length === 1, 'limit 截断结果数')
ok(search.matchSettings(SETTINGS_SEARCH_ENTRIES, '模型', 'zh-CN', sectionLabel, 60).length > 0, '真实条目表可被检索')
ok(ids(search.matchSettings(SETTINGS_SEARCH_ENTRIES, '本地模型', 'zh-CN', sectionLabel, 60)).includes('session-prompt-suggestions-local'), '真实条目表能搜到本地模型预测开关')
ok(ids(search.matchSettings(SETTINGS_SEARCH_ENTRIES, '费用', 'zh-CN', sectionLabel, 60))[0] === 'usage-profile', '搜「费用」先给用量与费用')
ok(ids(search.matchSettings(SETTINGS_SEARCH_ENTRIES, '用量', 'zh-CN', sectionLabel, 60)).includes('usage-profile'), '搜「用量」能找到个人主页')
ok(ids(search.matchSettings(SETTINGS_SEARCH_ENTRIES, '关掉提醒', 'zh-CN', sectionLabel, 60)).includes('notifications-event-question'), '「关掉提醒」去掉停用词后找到「需要你回答」')
ok(ids(search.matchSettings(SETTINGS_SEARCH_ENTRIES, '改成英文', 'zh-CN', sectionLabel, 60))[0] === 'appearance-language', '「改成英文」找到语言')
ok(ids(search.matchSettings(SETTINGS_SEARCH_ENTRIES, '黑色主题', 'zh-CN', sectionLabel, 60)).includes('appearance-theme'), '「黑色主题」拆词后找到主题')
ok(ids(search.matchSettings(SETTINGS_SEARCH_ENTRIES, 'turn off notifications', 'en-US', sectionLabel, 60)).includes('notifications-system'), '英文整句去掉停用词后能搜到')
ok(ids(search.matchSettings(SETTINGS_SEARCH_ENTRIES, '主题', 'zh-CN', sectionLabel, 60))[0] === 'appearance-theme', '整词能搜到时不走拆词')
ok(search.searchTerms('怎么把语言改成英文').terms.join() === '语言,英文', '停用词切开后得到要找的词')
const sectionOf = (id) => SETTINGS_SEARCH_ENTRIES.find((entry) => entry.id === id)?.section
ok(['appearance-language', 'appearance-send-key', 'appearance-time-format', 'login-startup', 'session-keep-awake'].every((id) => sectionOf(id) === 'general'), '语言、发送键、时间格式、开机自启、保持唤醒都在通用页')
ok(['appearance-code-wrap', 'appearance-diff-whitespace', 'appearance-files-show-hidden'].every((id) => sectionOf(id) === 'codeview'), '换行、diff、隐藏文件都在代码查看页')
ok(sectionOf('session-subagent-notify') === 'session', '子 Agent 通知在会话页')
ok(ids(search.matchSettings(SETTINGS_SEARCH_ENTRIES, '开机', 'zh-CN', sectionLabel, 60))[0] === 'login-startup', '搜「开机」先给开机自启')

ok(search.settingSelector('session-compact-at') === '[data-setting-id="session-compact-at"]', '选择器按 id 生成属性选择器')
ok(search.settingSelector('a"b') === '[data-setting-id="ab"]', '引号被剔除，不破坏选择器')
ok(search.settingSelector('a\\b') === '[data-setting-id="ab"]', '反斜杠被剔除，不破坏选择器')
ok(
  SETTINGS_SEARCH_ENTRIES.every((entry) => /^[a-z0-9-]+$/.test(entry.id)),
  '搜索条目 id 只用小写字母 / 数字 / 连字符（选择器安全的前提）'
)
const uniqueIds = new Set()
ok(ids(search.matchSettings(SETTINGS_SEARCH_ENTRIES, '编辑记忆', 'zh-CN', sectionLabel)).includes('memory-library'), '设置搜索可直接定位记忆列表')
ok(ids(search.matchSettings(SETTINGS_SEARCH_ENTRIES, 'preferences', 'en-US', sectionLabel)).includes('memory-sharing'), '英文设置搜索可定位记忆偏好')
let duplicated = null
for (const entry of SETTINGS_SEARCH_ENTRIES) {
  if (uniqueIds.has(entry.id)) duplicated = entry.id
  uniqueIds.add(entry.id)
}
ok(duplicated === null, `条目 id 唯一${duplicated ? `（重复：${duplicated}）` : ''}`)

let fired = 0
const unsubscribe = search.subscribeSettingReveal(() => {
  fired++
})
ok(search.getSettingReveal() === null, '初始没有待定位设置项')
search.requestSettingReveal({ section: 'session', id: 'session-compact-at' })
ok(fired === 1, '请求定位时通知订阅者')
ok(search.getSettingReveal().id === 'session-compact-at' && search.getSettingReveal().section === 'session', '定位目标带回分区与 id')
search.requestSettingReveal({ section: 'capabilities', tab: 'mcp', id: 'caps-mcp-login' })
ok(search.getSettingReveal().tab === 'mcp', '能力子页定位带回 tab')
ok(search.getSettingReveal().revision > 1, '同一目标重复请求也会推进 revision')
const countBeforeUnsubscribe = fired
unsubscribe()
search.requestSettingReveal({ section: 'appearance', id: 'appearance-theme' })
ok(fired === countBeforeUnsubscribe, '退订后不再收到通知')

console.log(`v3 设置搜索：命中排序 / 选择器安全 / 定位订阅 ${checks()} 项检查通过`)
