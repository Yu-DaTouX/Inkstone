import './lib/test-isolate.mjs'
import { fileURLToPath } from 'node:url'
import { bundleTestInMemory } from './lib/test-bundle.mjs'
import { createCountingAssertions } from './lib/test-report.mjs'

const source = fileURLToPath(
  new URL('../src/renderer/src/features/commands/command-message-search.ts', import.meta.url)
)
const bundled = await bundleTestInMemory({ entryPoints: [source] })
const mod = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`
)

const {
  shouldSearchGlobalSessions,
  buildCurrentSessionMessageItems,
  buildGlobalSessionMessageItems,
  findMatchingMessageId
} = mod

const { ok, equal, count } = createCountingAssertions()

// 1. 触发门槛：默认模式 >=2 字符，# 模式 >=1 字符，其他模式不触发
ok(!shouldSearchGlobalSessions('default', ''), '默认模式空查询不触发全局搜索')
ok(!shouldSearchGlobalSessions('default', 'a'), '默认模式 1 字符不触发全局搜索')
ok(shouldSearchGlobalSessions('default', 'ab'), '默认模式 2 字符触发全局搜索')
ok(shouldSearchGlobalSessions('message', '砚'), '# 模式 1 字符即可触发全局搜索')
ok(!shouldSearchGlobalSessions('action', 'search'), '/ 命令模式不触发全局内容搜索')
ok(!shouldSearchGlobalSessions('file', 'index'), '@ 文件模式不触发全局内容搜索')

// 2. 当前会话消息搜索：突破旧 2000 字符截断，返回居中命中片段
const longPrefix = '前导占位文本 '.repeat(450) // > 3000 字符
const currentMsgs = [
  { id: 'm1', role: 'user', text: '帮我查一下登录接口超时原因' },
  { id: 'm2', role: 'assistant', text: `${longPrefix}最终定位到关键错误码 ERR_TUNNEL_RESET_991 在握手阶段触发。` },
  { id: 'm3', role: 'assistant', text: '普通回复不包含目标词' }
]
const localItems = buildCurrentSessionMessageItems(currentMsgs, 'ERR_TUNNEL_RESET_991', (r) => (r === 'user' ? '你' : '助手'))
equal(localItems.length, 1, '能命中 2000 字符之后的正文内容')
equal(localItems[0].messageId, 'm2', '返回正确 messageId')
equal(localItems[0].group, 'message', '归入当前会话消息分组')
ok(localItems[0].description.includes('ERR_TUNNEL_RESET_991'), '片段居中包含命中词而非只截前 72 字')
ok(localItems[0].description.startsWith('…'), '超长文本前半部分用省略号截断')

// 3. 全部会话全文搜索结果组装、去重与元信息展示
const sessions = [
  { id: 's1', path: 'C:\\sessions\\s1.jsonl', cwd: 'E:\\pi-desktop', title: '修复代理握手', updatedAt: 1000, createdAt: 900, messageCount: 5, named: true },
  { id: 's2', path: 'C:\\sessions\\s2.jsonl', cwd: 'E:\\web-app', title: '重构搜索栏', updatedAt: 2000, createdAt: 1500, messageCount: 8, named: true, archivedAt: 1900 }
]
const hits = [
  { path: 'C:/sessions/s1.jsonl', snippet: '排查到 ERR_TUNNEL_RESET_991 来自中继隧道', matches: 3, updatedAt: 1000 },
  { path: 'C:\\sessions\\s2.jsonl', snippet: '在搜索栏增加 ERR_TUNNEL_RESET_991 过滤提示', matches: 1, updatedAt: 2000 },
  { path: 'C:\\sessions\\orphan.jsonl', snippet: '旧会话也出现过 ERR_TUNNEL_RESET_991', matches: 2, updatedAt: 3000 }
]

const globalAll = buildGlobalSessionMessageItems({
  hits,
  sessions,
  titles: { s1: '自动标题' },
  manualTitles: { s1: '手动标题优先' },
  query: 'ERR_TUNNEL_RESET_991',
  archivedLabel: '已归档',
  matchesSuffix: '处命中',
  fallbackTitle: (at) => `fallback-${at}`
})
equal(globalAll.length, 3, '返回全部 3 条全局命中')
equal(globalAll[0].group, 'globalMessage', '归入 globalMessage 分组')
equal(globalAll[0].label, '手动标题优先', '手动标题优先于自动标题和默认标题')
ok(globalAll[0].meta.includes('3 处命中'), '多处命中在 meta 中标注命中次数')
ok(globalAll[1].meta.includes('已归档'), '归档会话在 meta 中标注已归档')
equal(globalAll[2].label, 'fallback-3000', '不在列表中的会话使用兜底标题')

// 4. 去重：排除已展示的会话路径（大小写与斜杠风格无关）
const globalDeduped = buildGlobalSessionMessageItems({
  hits,
  sessions,
  titles: {},
  manualTitles: {},
  query: 'ERR_TUNNEL_RESET_991',
  excludePaths: ['c:/sessions/s1.jsonl'],
  archivedLabel: '已归档',
  matchesSuffix: '处命中',
  fallbackTitle: (at) => `fallback-${at}`
})
equal(globalDeduped.length, 2, '已展示会话路径按标准化路径去重')
ok(globalDeduped.every((it) => !it.sessionPath.toLowerCase().includes('s1.jsonl')), 's1 不再重复出现')

// 5. 切会话后自动匹配目标消息 ID
equal(
  findMatchingMessageId(
    [
      { id: 'a1', text: '只有前半个关键词 tunnel' },
      { id: 'a2', text: '同时包含 tunnel 与 reset 的目标消息' }
    ],
    'tunnel reset'
  ),
  'a2',
  '优先命中包含全部关键词的消息'
)
equal(
  findMatchingMessageId([{ id: 'b1', text: '仅命中 tunnel' }], 'tunnel missing'),
  'b1',
  '部分命中时回退到重合度最高的消息'
)
equal(findMatchingMessageId([{ id: 'c1', text: '无关消息' }], 'absent'), null, '完全不命中返回 null')

console.log(`command-message-search 检查通过：${count()} 项`)
