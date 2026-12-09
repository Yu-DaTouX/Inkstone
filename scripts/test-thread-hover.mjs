import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { bundleTestInMemory } from './lib/test-bundle.mjs'
import { fileURLToPath } from 'node:url'

const entry = fileURLToPath(new URL('../src/renderer/src/features/sidebar/thread-hover.ts', import.meta.url))
const textEntry = fileURLToPath(new URL('../src/renderer/src/features/sidebar/sidebar-text.ts', import.meta.url))
const load = async (file) => {
  const result = await bundleTestInMemory({ entryPoints: [file] })
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)
}
const { threadHoverDetail } = await load(entry)
const { sidebarText } = await load(textEntry)
const zh = sidebarText('zh-CN')

const now = Date.parse('2026-12-10T12:00:00')
const base = { cwd: 'E:\\pi-desktop', itemCount: 0, createdAt: new Date(now - 3_600_000).toISOString(), activityAt: now - 3_600_000 }

const empty = threadHoverDetail(base, now, 'zh-CN', zh)
assert.equal('excerpt' in empty, false, '卡片不再带回复摘要')
assert.equal(empty.cwd, 'E:\\pi-desktop')
assert.equal(empty.facts.length, 1, '无消息数，且创建与更新同一刻时只显示创建时间')
assert.ok(empty.facts[0].startsWith('创建 '))

const full = threadHoverDetail({ ...base, itemCount: 1234, activityAt: now }, now, 'zh-CN', zh)
assert.equal(full.facts[0], '1,234 条消息')
assert.ok(full.facts[2].startsWith('更新 '), '更新晚于创建一分钟以上时显示更新时间')


const lastYear = threadHoverDetail({ ...base, createdAt: '2025-03-01T08:00:00Z' }, now, 'zh-CN', zh)
assert.match(lastYear.facts[0], /2025/, '跨年时带年份')

console.log('thread-hover ok')
