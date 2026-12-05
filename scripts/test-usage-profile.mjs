import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { usageStreaks, contributionGrid, hourProfile } = await compile('src/renderer/src/features/usage/profile-data.ts')
  const { usageChartData } = await compile('src/renderer/src/features/usage/usage-page-data.ts')
  const s = await compile('src/shared/usage-stats.ts')

  const day = (i) => {
    const d = new Date(2026, 0, 5 + i)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }
  const heatOf = (tokens) => tokens.map((n, i) => ({ date: day(i), tokens: n }))

  assert.deepEqual(usageStreaks(heatOf([1, 1, 1, 0, 1, 1, 0])), { current: 2, longest: 3, activeDays: 5 })
  ok(true, '今天没有用量时，截至昨天的连续天数仍算当前连续')
  assert.deepEqual(usageStreaks(heatOf([1, 0, 1, 1, 1, 1])), { current: 4, longest: 4, activeDays: 5 })
  assert.deepEqual(usageStreaks(heatOf([1, 1, 0, 0])), { current: 0, longest: 2, activeDays: 2 })
  assert.deepEqual(usageStreaks([]), { current: 0, longest: 0, activeDays: 0 })
  ok(true, '断开两天后当前连续归零，空数据全为 0')

  const year = heatOf(Array.from({ length: 52 * 7 + 3 }, (_, i) => (i % 5 === 0 ? i + 1 : 0)))
  const grid = contributionGrid(year)
  ok(grid.weeks.length === 53 && grid.weeks[0].length === 7 && grid.weeks.at(-1).length === 3, '格子按周切成列，最后一周可不满 7 天')
  const cells = grid.weeks.flat()
  ok(cells.every((cell) => (cell.tokens > 0) === (cell.level > 0)), '只有有用量的日子才有颜色')
  ok(cells.some((cell) => cell.level === 1) && cells.some((cell) => cell.level === 4), '按活跃日分位数分出 1–4 档')
  const big = contributionGrid(heatOf([1, 2, 3, 4, 1e9, 0, 0]))
  ok(big.weeks[0].slice(0, 5).map((cell) => cell.level).join() === '1,1,2,3,4', '单日极值不会把其他日子压成同一档')
  ok(grid.months.every((item, i) => i === 0 || item.col - grid.months[i - 1].col >= 3), '月份标签不挤在相邻两列')
  ok(grid.months.length >= 12 && grid.months.every((item) => item.month === Number(grid.weeks[item.col][0].date.slice(5, 7)) - 1), '每个月份标签对齐到该月第一周')

  ok(hourProfile(undefined) === null && hourProfile(new Array(24).fill(0)) === null && hourProfile([1, 2]) === null, '没有小时数据、全为 0 或长度不对时不画时段图')
  const hours = new Array(24).fill(0)
  hours[21] = 6
  hours[22] = 2
  hours[9] = 2
  const profile = hourProfile(hours)
  ok(profile.peak === 21 && profile.bars[21].ratio === 1 && profile.bars[9].ratio === 2 / 6, '高峰小时与相对高度')
  ok(profile.period === 'evening' && profile.periodShare === 0.8, '按四个时段汇总并给出占比最高的时段')

  const costHeat = [{ date: '2026-11-01', tokens: 10, cost: 0.25 }, { date: '2026-11-02', tokens: 0 }]
  const costChart = usageChartData(costHeat, '7d', (usd) => `$${usd.toFixed(2)}`)
  ok(costChart.points.at(-2).value === 25 && costChart.points.at(-1).value === 0 && costChart.points.at(-2).title === '2026-11-01 · $0.25', '费用趋势以分为单位绘制，提示保留原币值')
  ok(usageChartData(costHeat, '7d').points.at(-2).value === 10, '默认仍是 Token 趋势')

  const now = new Date(2026, 10, 20, 12).getTime()
  const today = s.localDay(now)
  const view = s.aggregateUsageSources({ main: [{ [today]: { m: 3, t: 100, c: 0.5, h: { 9: 1, 21: 2 }, models: {} } }], subagents: [{ [today]: { m: 0, t: 50, c: 0.25, h: {}, models: {} } }] }, 'all', now)
  ok(view.hours.length === 24 && view.hours[21] === 2 && view.hours[9] === 1, '统计结果带 24 小时消息分布')
  ok(view.heat.at(-1).tokens === 150 && view.heat.at(-1).cost === 0.75 && view.heat.at(-2).cost === 0, '热力日数据带当日费用（含子代理）')
})
