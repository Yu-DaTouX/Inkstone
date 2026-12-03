import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url))

async function loadTs(rel) {
  const result = await build({
    entryPoints: [here(rel)],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    logLevel: 'silent'
  })
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)
}

const limits = await loadTs('../src/shared/context-limits.ts')
const { autoCompactAt, normalizeAutoCompactTokens } = limits
assert.ok(!('CONTEXT_TRIM_STEPS' in limits) && !('contextTrimAt' in limits), '裁剪已删除，shared 不再导出裁剪档位')
assert.equal(autoCompactAt(375_000, 1_000_000), 375_000, '窗口足够时按自定义值')
assert.equal(autoCompactAt(375_000, 300_000), 270_000, '窗口小按 90% 提前')
assert.equal(autoCompactAt(375_000, 0), 375_000, '窗口未知时用设置值')
assert.equal(normalizeAutoCompactTokens(375_000), 375_000, '自定义上限不被旧档位过滤')
for (const invalid of [99_000, 800_001, 250_500, '250000', Infinity, NaN]) {
  assert.equal(normalizeAutoCompactTokens(invalid), undefined, '非法存储值退回默认')
}

const { COMPACTION_LIMIT_STOPS, parseCompactionLimit, snapCompactionLimit } = await loadTs('../src/renderer/src/features/settings/context/compaction-limit-control.ts')
assert.deepEqual([...COMPACTION_LIMIT_STOPS], [250_000, 400_000, 600_000, 800_000])
assert.deepEqual([242_000, 407_000, 589_000, 789_000, 375_000].map(snapCompactionLimit), [250_000, 400_000, 600_000, 800_000, 375_000])
assert.deepEqual(['375k', '375000', '375', ' 250 K ', '901k', '250.5k', '2e5', ''].map(parseCompactionLimit), [375_000, 375_000, 375_000, 250_000, null, null, null, null])

const usage = await loadTs('../src/renderer/src/features/settings/usage/usage-model.ts')
const { DAILY_MAX_DAYS, usageBars, dailyEntries } = usage
assert.equal(DAILY_MAX_DAYS, 30, '按日最多 30 天')

const bars = usageBars([
  { key: 'a', value: 100 },
  { key: 'b', value: 50 },
  { key: 'c', value: 0 }
])
assert.equal(bars.length, 3)
assert.equal(bars[0].ratio, 1, '最大值条形占满')
assert.equal(bars[1].share, 50 / 150, '占比按总量计算')
assert.equal(bars[1].ratio, 0.5, '条形按最大值归一')
assert.equal(bars[2].ratio, 0, '零值不产生 NaN')
assert.equal(bars[0].label, 'a', '缺省标签用 key')
assert.deepEqual(usageBars([]), [], '空输入返回空数组')
const zero = usageBars([{ key: 'x', value: 0 }])
assert.equal(zero[0].share, 0, '总量为 0 时占比为 0，不产生 NaN')

const heat = Array.from({ length: 40 }, (_, i) => ({ date: `2026-01-${String(i + 1).padStart(2, '0')}`, tokens: i }))
assert.equal(dailyEntries(heat, '7d').length, 7, '近 7 天取尾部 7 项')
assert.equal(dailyEntries(heat, '7d').at(-1).value, 39, '取的是最近一天')
assert.equal(dailyEntries(heat, '30d').length, 30, '近 30 天取尾部 30 项')
assert.equal(dailyEntries(heat, 'all').length, 30, '全部也夹在最多 30 天')
assert.equal(dailyEntries([], 'all').length, 0, '没有热度数据时返回空')

const types = await loadTs('../src/renderer/src/features/settings/types.ts')
const { resolveLegacyView, isSettingsSectionId, SETTINGS_SECTIONS } = types
assert.ok(SETTINGS_SECTIONS.some((section) => section.id === 'session'), '会话与上下文分区存在')
assert.ok(!SETTINGS_SECTIONS.some((section) => section.id === 'context'), '上下文并入会话分区，不再独立')
assert.equal(isSettingsSectionId('context'), false, 'context 不再是独立分区')
assert.deepEqual(resolveLegacyView('context'), { kind: 'section', view: 'context', section: 'session' }, '旧深链接 context 落到会话与上下文分区')

console.log('v3 上下文设置 / 用量图表：阈值、分组、深链接检查通过')
