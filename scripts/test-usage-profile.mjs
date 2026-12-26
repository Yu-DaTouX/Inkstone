import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { usageStreaks, contributionGrid, hourProfile, weeksThatFit, recentWeeks } = await compile('src/renderer/src/features/usage/profile-data.ts')
  const { usageChartData, tokenMillions } = await compile('src/renderer/src/features/usage/usage-page-data.ts')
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

  ok(weeksThatFit(0, 9, 3) === 0 && weeksThatFit(633, 9, 3) === 53 && weeksThatFit(632, 9, 3) === 52 && weeksThatFit(5, 9, 3) === 1, '按可用宽度算能放下的周数，至少一列')
  ok(recentWeeks(grid, 60) === grid && recentWeeks(grid, 53) === grid, '放得下时原样返回')
  const tail = recentWeeks(grid, 20)
  ok(tail.weeks.length === 20 && tail.weeks.at(-1) === grid.weeks.at(-1) && tail.weeks[0] === grid.weeks[33], '放不下时只留最近若干周，最新一周仍在最右')
  ok(tail.months.every((item) => item.col >= 0 && item.col < 20 && item.month === Number(tail.weeks[item.col][0].date.slice(5, 7)) - 1), '裁剪后月份标签按新列号重新对齐')
  ok(tail.months.every((item, i) => i === 0 || item.col - tail.months[i - 1].col >= 3), '裁剪后月份标签仍不挤在相邻列')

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
  assert.deepEqual([1_250_000_000, 3_017_200_000, 125_000_000, 2_500_000, 80_000, 1_000, 0].map(tokenMillions), ['1,250M', '3,017.2M', '125M', '2.5M', '0.08M', '<0.01M', '0M'])
  ok(true, '趋势刻度与提示统一用百万单位 M，不出现 B 或原始整数')
  const tokenTitle = usageChartData([{ date: '2026-11-01', tokens: 3_017_200_000 }], '7d').points.at(-1).title
  ok(tokenTitle === '2026-11-01 · 3,017.2M Token', 'Token 趋势的悬浮提示用 M', tokenTitle)

  const now = new Date(2026, 10, 20, 12).getTime()
  const today = s.localDay(now)
  const view = s.aggregateUsageSources({ main: [{ [today]: { m: 3, t: 100, c: 0.5, h: { 9: 1, 21: 2 }, models: {} } }], subagents: [{ [today]: { m: 0, t: 50, c: 0.25, h: {}, models: {} } }] }, 'all', now)
  ok(view.hours.length === 24 && view.hours[21] === 2 && view.hours[9] === 1, '统计结果带 24 小时消息分布')
  ok(view.heat.at(-1).tokens === 150 && view.heat.at(-1).cost === 0.75 && view.heat.at(-2).cost === 0, '热力日数据带当日费用（含子代理）')
  ok(view.heat.at(-1).messages === 3 && view.heat.at(-2).messages === 0, '热力日数据带当日主会话消息数，供格子悬浮详情')
  const ranged = s.aggregateUsageSources({ main: [{ [s.localDay(now - 20 * 86400000)]: { m: 4, t: 10, h: {}, models: {} } }], subagents: [] }, '7d', now)
  ok(ranged.heat.find((d) => d.date === s.localDay(now - 20 * 86400000))?.messages === 4, '格子消息数和 Token 一样不受统计范围限制')

  const { shareWindow, earliestShareDay } = await compile('src/renderer/src/features/usage/share-window.ts')
  const d10 = s.localDay(now - 10 * 86400000)
  const d3 = s.localDay(now - 3 * 86400000)
  const k = (cr) => ({ ...s.emptyParts(), i: 10, cr, sv: cr / 100 })
  const longSession = { [d10]: { m: 2, t: 100, c: 1, h: {}, models: { 'a/x': 100 }, modelCost: { 'a/x': 1 }, k: k(10), mk: { 'a/x': k(10) } }, [d3]: { m: 1, t: 50, c: 0.5, h: {}, models: { 'b/y': 50 }, modelCost: { 'b/y': 0.5 }, k: k(30), mk: { 'b/y': k(30) } } }
  const oldSession = { [d10]: { m: 1, t: 20, c: 0.2, h: {}, models: { 'a/x': 20 }, modelCost: { 'a/x': 0.2 } } }
  const all = s.aggregateUsageSources({ main: [longSession, oldSession], subagents: [] }, 'all', now)
  ok(all.days.find((d) => d.date === d3)?.sessions === 1 && all.days.find((d) => d.date === d10)?.sessions === 1, '每天记下最后活跃在这天的会话数')
  const since5 = shareWindow(all.days, s.localDay(now - 5 * 86400000))
  ok(since5.tokens === 50 && since5.sessions === 1 && since5.activeDays === 1 && Math.abs(since5.cost - 0.5) < 1e-9, '自选起始日期：只算这天以来的 Token、费用、会话和活跃天数')
  ok(since5.models.length === 1 && since5.models[0].key === s.usageModelId('b/y') && since5.hitRate === 0.75 && Math.abs(since5.savings - 0.3) < 1e-9, '自选起始日期：模型、命中率和缓存省下的钱也按这段时间算')
  const sinceAll = shareWindow(all.days, d10)
  ok(sinceAll.tokens === 170 && sinceAll.sessions === 2 && sinceAll.models[0].tokens === 120, '起始日期早于所有用量时，跨天的会话只算一次')
  ok(earliestShareDay(all.days) === d10, '可选的最早一天是第一笔用量那天')

  const { cardAccent, dominantHex, parseHex } = await compile('src/renderer/src/features/usage/card-accent.ts')
  ok(parseHex('#7c5cff')?.join() === '124,92,255' && parseHex('nope') === null, '颜色只认 #RRGGBB')
  const purple = cardAccent('#7C5CFF')
  ok(/^light-dark\(oklch\(0\.5 [0-9.]+ [0-9.]+\), oklch\(0\.8 [0-9.]+ [0-9.]+\)\)$/.test(purple), '强调色明度按浅色、深色主题定死，换什么颜色字都看得清')
  ok(cardAccent('#808080').includes('oklch(0.5 0.000'), '几乎没有彩度的颜色当灰色')
  const px = new Uint8ClampedArray([40, 160, 90, 255, 40, 160, 90, 255, 240, 240, 240, 255, 200, 30, 30, 0])
  ok(dominantHex(px) === '#28a05a', '头像主色：略过灰色和透明像素，取最重的色相')
  ok(dominantHex(new Uint8ClampedArray([200, 200, 200, 255])) === null, '头像全是灰色时没有主色，名片退回主题色')

  const { overviewPeriods, RANGE_GRAINS, previousValue } = await compile('src/renderer/src/features/usage/token-periods.ts')
  const detail = Array.from({ length: 90 }, (_, i) => ({ date: day(i), tokens: i % 3 === 0 ? 100 : 0, cost: 0, messages: 1, models: {} }))
  ok(overviewPeriods(detail, 'day', '7d').length === 7 && overviewPeriods(detail, 'day', '7d').at(-1).to === day(89), '选 7 天时按日曲线正好 7 个点，截到今天')
  ok(overviewPeriods(detail, 'day', '30d').length === 30, '选 30 天时按日曲线 30 个点')
  const flat = Array.from({ length: 30 }, (_, i) => ({ ...detail[i], date: new Date(Date.UTC(2026, 2, 1 + i)).toISOString().slice(0, 10), tokens: 100 }))
  const buckets = overviewPeriods(flat, 'week', '30d')
  const pick = day => day.tokens
  ok(buckets[0].daily.length === 1 && previousValue(buckets[0], buckets[1], false, pick) === undefined, '首周只有周日，不能当作完整上周计算增长')
  ok(previousValue(buckets[1], buckets[2], false, pick) === 700, '完整周互相比较')
  ok(previousValue(buckets.at(-2), buckets.at(-1), true, pick) === 100, '本周一与上周一比较')
  const months = overviewPeriods(flat.map((d, i) => ({ ...d, date: new Date(Date.UTC(2026, 1, 28 + i)).toISOString().slice(0, 10) })), 'month', 'all')
  ok(previousValue(months[0], months[1], true, pick) === undefined, '缺少月初的首月不充当上月同期')
  const weeks30 = overviewPeriods(detail, 'week', '30d')
  ok(weeks30.length <= 5 && weeks30[0].from >= day(60), '选 30 天按周时只算范围内的天')
  ok(overviewPeriods(detail, 'day', 'all').length === 30, '全部时按日仍画最近 30 天')
  ok(RANGE_GRAINS['7d'].join() === 'day' && RANGE_GRAINS['30d'].join() === 'day,week' && RANGE_GRAINS.all.length === 3, '范围短时不给选周、月')
})
