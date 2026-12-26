import './lib/test-isolate.mjs'
import { build } from 'esbuild'
import { pathToFileURL } from 'node:url'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  await runVisualBlockTests(ok)
})

export async function runVisualBlockTests(ok) {
  await build({ entryPoints: ['src/shared/visual-blocks.ts'], outfile: 'out/test/visual-blocks.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  const { parseVisualBlock, niceScale, isVisualBlockLang, safeHttpUrl } = await import(pathToFileURL('out/test/visual-blocks.mjs').href)

  const chart = parseVisualBlock('yan-chart', JSON.stringify({
    title: 'TDFlow：人工测试 vs AI 自行生成测试', unit: '%', labels: ['AI 生成测试', '人工提供测试'],
    series: [{ name: '成功率', values: [68, 94.3] }], source: '论文表 2',
    stats: [{ label: 'AI 自行生成测试', value: '68.0%', detail: '平均 $4.12 / 任务' }],
    sources: [{ url: 'https://aclanthology.org/x', label: 'ACL Anthology' }]
  }))
  ok(chart.ok && chart.block.kind === 'chart' && chart.block.type === 'bar' && chart.block.series[0].values[1] === 94.3, '图表：合法数据解析为柱状图')
  ok(!parseVisualBlock('yan-chart', JSON.stringify({ title: 't', labels: ['a'], series: [{ name: 's', values: [1] }] })).ok, '图表：缺数据来源拒绝绘制')
  ok(!parseVisualBlock('yan-chart', JSON.stringify({ title: 't', labels: ['a', 'b'], series: [{ name: 's', values: [1] }], source: 'x' })).ok, '图表：数值个数与类别不符拒绝')
  ok(!parseVisualBlock('yan-chart', JSON.stringify({ title: 't', labels: ['a'], series: [{ name: 's', values: ['9'] }], source: 'x' })).ok, '图表：非数字拒绝')
  ok(!parseVisualBlock('yan-chart', JSON.stringify({ title: 't', labels: ['a'], series: [{ name: 's', values: [120] }], source: 'x', max: 100 })).ok, '图表：超过声明上限拒绝')
  ok(!parseVisualBlock('yan-chart', '{"title": "半截').ok, '流式半截 JSON 不解析')
  const unsafe = parseVisualBlock('yan-cards', JSON.stringify({ items: [{ title: 'x', links: [{ label: 'x', url: 'javascript:alert(1)' }] }] }))
  ok(!unsafe.ok, '卡片：危险协议链接拒绝')
  const cards = parseVisualBlock('yan-cards', JSON.stringify({ items: [{ title: 'Typora', badge: '所见即所得', description: '简洁', links: [{ label: '官方网站', url: 'https://typora.io' }] }] }))
  ok(cards.ok && cards.block.items[0].links[0].url === 'https://typora.io/', '卡片：条目与原链接')
  const flow = parseVisualBlock('yan-flow', JSON.stringify({ join: 'plus', steps: [{ icon: 'agent', title: 'Agent 编写测试', detail: 'TestLoadKeyFromEnv' }, { icon: 'checklist', title: '评分器隐藏测试' }], result: { tone: 'err', text: '重复定义 → 编译失败' } }))
  ok(flow.ok && flow.block.join === 'plus' && flow.block.result.tone === 'err', '流程：步骤、连接符与结果')
  ok(!parseVisualBlock('yan-flow', JSON.stringify({ steps: [] })).ok, '流程：没有步骤拒绝')
  ok(!parseVisualBlock('yan-flow', JSON.stringify({ steps: [{ title: 'a' }], result: { tone: 'red', text: 'x' } })).ok, '流程：未知语气拒绝')
  ok(isVisualBlockLang('yan-chart') && isVisualBlockLang('mermaid') && isVisualBlockLang('yan-widget') && !isVisualBlockLang('json') && !isVisualBlockLang(undefined), '只认约定的标签')
  const base = { title: 't', labels: ['a', 'b'], source: 'x' }
  ok(parseVisualBlock('yan-chart', JSON.stringify({ ...base, type: 'hbar', series: [{ name: 's', values: [1, 2] }] })).ok, '图表：横向柱')
  ok(!parseVisualBlock('yan-chart', JSON.stringify({ ...base, type: 'pie', series: [{ name: 's', values: [1, 2] }] })).ok, '图表：未知形态拒绝')
  ok(!parseVisualBlock('yan-chart', JSON.stringify({ ...base, type: 'dumbbell', series: [{ name: 's', values: [1, 2] }] })).ok, '图表：哑铃图必须恰好两组')
  ok(parseVisualBlock('yan-chart', JSON.stringify({ ...base, type: 'diverging', series: [{ name: 's', values: [-3, 2] }] })).ok, '图表：偏离基准可为负')
  {
    const single = parseVisualBlock('yan-chart', JSON.stringify({ ...base, type: 'bar', series: [{ name: 's', values: [-3, 2] }] }))
    ok(single.ok && single.block.type === 'diverging', '图表：单组柱含负数时改用偏离基准画法')
  }
  ok(!parseVisualBlock('yan-chart', JSON.stringify({ ...base, type: 'bar', series: [{ name: 'a', values: [-3, 2] }, { name: 'b', values: [1, 2] }] })).ok, '图表：多组柱含负数仍拒绝')
  {
    const rows = parseVisualBlock('yan-chart', JSON.stringify({ type: 'bar', title: '知识与推理', xKey: 'bench', series: [{ key: '27B', name: 'Qwen3.8-27B' }, { key: 'fn', name: 'Flash-Next' }, { key: 'opus', name: 'Claude Opus 4.6 Max' }], data: [{ bench: 'GPQA Diamond', '27B': 89.2, fn: 91.7, opus: 91.3 }, { bench: 'HLE（跨学科难题）', '27B': 30.8, fn: 35.9, opus: 40.0 }], source: '模型卡' }))
    ok(rows.ok && rows.block.labels.join() === 'GPQA Diamond,HLE（跨学科难题）' && rows.block.series.map((s) => s.name).join() === 'Qwen3.8-27B,Flash-Next,Claude Opus 4.6 Max' && rows.block.series[1].values.join() === '91.7,35.9', '图表：xKey + data 行 + series.key 按 labels / values 兼容')
    const guess = parseVisualBlock('yan-chart', JSON.stringify({ title: 't', data: [{ name: 'a', x: 1, y: 2 }, { name: 'b', x: 3, y: 4 }], source: 's' }))
    ok(guess.ok && guess.block.labels.join() === 'a,b' && guess.block.series.map((s) => s.name).join() === 'x,y' && guess.block.series[1].values.join() === '2,4', '图表：只有 data 行时文字列作类别、数字列作系列')
    const chartjs = parseVisualBlock('yan-chart', JSON.stringify({ title: 't', data: { labels: ['a', 'b'], datasets: [{ label: 'v', data: [1, 2] }] }, source: 's' }))
    ok(chartjs.ok && chartjs.block.series[0].name === 'v' && chartjs.block.series[0].values[1] === 2, '图表：Chart.js 的 labels / datasets 兼容')
    const echarts = parseVisualBlock('yan-chart', JSON.stringify({ title: 't', xAxis: { data: ['a', 'b'] }, series: [{ name: 'v', data: [3, 4] }], source: 's' }))
    ok(echarts.ok && echarts.block.labels[1] === 'b' && echarts.block.series[0].values[0] === 3, '图表：ECharts 的 xAxis.data / series.data 兼容')
    ok(!parseVisualBlock('yan-chart', JSON.stringify({ title: 't', xKey: 'k', data: [{ k: 'a', v: 1 }] })).ok, '图表：兼容写法缺数据来源仍拒绝')
  }
  ok(!parseVisualBlock('yan-chart', JSON.stringify({ ...base, type: 'stacked', max: 4, series: [{ name: 'a', values: [3, 1] }, { name: 'b', values: [2, 1] }] })).ok, '图表：堆叠总和超过上限拒绝')
  const slider = { label: '人数', min: 0, max: 12, initial: 4, totalLabel: '合计' }
  const sliderChart = { ...base, type: 'hbar', series: [{ name: '用量', values: [320, 600] }], slider }
  const interactive = (patch = {}) => parseVisualBlock('yan-chart', JSON.stringify({ ...sliderChart, ...patch }), { yaml: false })
  const parsedSlider = interactive()
  ok(parsedSlider.ok && JSON.stringify(parsedSlider.block.slider) === JSON.stringify(slider) && parsedSlider.block.series[0].values.join() === '320,600', '图表滑块：接受有效范围并保留初始数据')
  ok([null, { ...slider, min: -1 }, { ...slider, max: 1001 }, { ...slider, min: 4, max: 4 }, { ...slider, initial: 0 }, { ...slider, initial: 13 }, { ...slider, initial: 2.5 }].every((invalid) => !interactive({ slider: invalid }).ok), '图表滑块：拒绝无效、非整数或越界范围')
  ok([{ type: 'line' }, { max: 5000 }, { stats: [] }, { series: [{ name: 'a', values: [1, 2] }, { name: 'b', values: [3, 4] }] }, { series: [{ name: 'a', values: [-1, 2] }] }, { series: [{ name: 'a', values: [1e308, 0] }] }].every((patch) => !interactive(patch).ok), '图表滑块：拒绝不支持的图表组合和乘数溢出')
  const stats = parseVisualBlock('yan-stats', JSON.stringify({ items: [{ label: '耗时', value: 28, delta: '-33%', trend: 'down', good: 'down', spark: [42, 28] }, { label: '额度', value: '4.2/5', meter: { value: 9, max: 5 } }] }))
  ok(stats.ok && stats.block.items[0].value === '28' && stats.block.items[1].meter.value === 5, '指标：数字值转文字，进度条封顶')
  ok(!parseVisualBlock('yan-stats', JSON.stringify({ items: [{ label: 'a', value: '1', trend: 'sideways' }] })).ok, '指标：未知趋势拒绝')
  ok(!parseVisualBlock('yan-cards', JSON.stringify({ layout: 'grid', items: [{ title: 'a', recommended: true }, { title: 'b', recommended: true }] })).ok, '卡片：最多一个推荐')
  const alias = parseVisualBlock('yan-cards', JSON.stringify({ title: 't', cards: [{ title: '层', value: '热修复', desc: '说明' }, { title: '图', caption: '图注' }] }))
  ok(alias.ok && alias.block.items.length === 2 && alias.block.items[0].description === '说明' && alias.block.items[0].meta === '热修复' && alias.block.items[1].description === '图注', '卡片：cards / desc / value / caption 按 items / description / meta 兼容')
  ok(!parseVisualBlock('yan-cards', JSON.stringify({ title: 't', rows: [] })).ok, '卡片：既没有 items 也没有 cards 仍然无效')
  const bare = parseVisualBlock('yan-cards', JSON.stringify([{ title: '西 · 沙漠村庄', body: '红方出生点' }, { title: '东', text: '蓝方' }, { title: '北', detail: '丘陵' }]))
  ok(bare.ok && bare.block.items.length === 3 && bare.block.items[0].description === '红方出生点' && bare.block.items[1].description === '蓝方' && bare.block.items[2].description === '丘陵', '卡片：顶层直接写数组按 items 处理，body / text / detail 按 description 兼容')
  ok(parseVisualBlock('yan-steps', JSON.stringify([{ title: 'a', body: 'x' }, { title: 'b', body: 'y' }])).ok && parseVisualBlock('yan-record', JSON.stringify([{ label: '版本', value: '1.0' }])).ok === false && parseVisualBlock('yan-stats', JSON.stringify([{ label: 'a', value: '1' }])).ok, '步骤与指标：顶层数组按列表处理；记录卡缺标题仍无效')
  ok(!parseVisualBlock('yan-chart', JSON.stringify([1, 2])).ok, '图表：顶层数组仍无效')
  ok(parseVisualBlock('yan-record', JSON.stringify({ title: 'pkg', fields: [{ label: '版本', value: '1.0' }] })).ok, '记录卡：标题与字段')
  const steps = parseVisualBlock('yan-steps', JSON.stringify({ loop: true, steps: [{ title: 'a', body: 'x' }, { title: 'b', body: 'y' }] }))
  ok(steps.ok && steps.block.loop === true && !parseVisualBlock('yan-steps', JSON.stringify({ steps: [{ title: 'a', body: 'x' }] })).ok, '分步：至少两步，可循环')
  ok(safeHttpUrl('https://u:p@example.com') === null && safeHttpUrl('http://example.com') === 'http://example.com/', '链接：拒绝带账号地址')
  await build({ entryPoints: ['src/shared/question-form.ts'], outfile: 'out/test/question-form.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  const form = await import(pathToFileURL('out/test/question-form.mjs').href)
  const fields = form.parseQuestionFields([
    { name: 'side', label: '你是哪一方？', kind: 'choice', options: [{ label: '甲方', description: '委托方' }, '乙方'] },
    { name: 'tags', label: '关注点', kind: 'multi', options: ['价格', '工期', '质量'] },
    { name: 'deadline', label: '截止', kind: 'date' },
    { name: 'budget', label: '预算', kind: 'range', min: 0, max: 5000, step: 100 }
  ])
  ok(fields.length === 4 && fields[0].options[1].label === '乙方', '表单：选项可写文字或对象')
  const picked = form.parseQuestionOptions(['甲', { label: '乙（推荐）', description: '说明', preview: '\n  ┌─┐\n\t└─┘\n' }, { label: '丙', recommended: true }], 'options', 'choice')
  ok(picked[0].label === '乙' && picked[0].recommended === true && picked[0].preview === '  ┌─┐\n  └─┘' && picked.filter((o) => o.recommended).length === 1 && picked[1].label === '甲', '选项：推荐写进名字也认，只留一个并排第一，示意图保留首行缩进')
  await build({ entryPoints: ['src/shared/mono-cells.ts'], outfile: 'out/test/mono-cells.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  const { monoRuns, alignBoxes } = await import(pathToFileURL('out/test/mono-cells.mjs').href)
  const runs = monoRuns('│ 登录 ok，│')
  ok(runs.map((r) => r.text).join('') === '│ 登录 ok，│' && runs.filter((r) => r.wide).map((r) => r.text).join('') === '登录，', '示意图：中文和全角标点单独成格，边框和英文不动')
  ok(monoRuns('│ ☐ a').filter((r) => r.symbol).map((r) => r.text).join('') === '☐', '示意图：勾选框等符号单独钉成一格')
  // DeepSeek V4.1 Flash 实测画出的两张图，中文行各差一两格
  const drawn = [
    ['┌────────────────────────────────┐', '│  待 办                    3 项  │', '│  ┌──────────────────────┐ 添加  │', '│  │ 添加新任务…           │      │', '│  └──────────────────────┘      │', '│  ○  □  买牛奶                  │', '│  2 项待完成 · 1 项已完成        │', '└────────────────────────────────┘'],
    ['┌──────────────┬───────────────────────────────────────┐', '│  待 办        │  今天            [ 添加新任务… ]  ＋   │', '│              ├───────────────────┬───────────────────┤', '│ ● 全部    5  │  待完成           │  已完成           │', '│ ○ 今天    3  │  ┌─────────────┐  │  ┌─────────────┐  │', '│ ○ 已完成  2  │  │ □ 买牛奶     │  │  │ ☑ 回复邮件   │  │', '│              │  └─────────────┘  │  └─────────────┘  │', '└──────────────┴───────────────────┴───────────────────┘']
  ].map((lines) => lines.join('\n'))
  const cells = (line) => monoRuns(line).reduce((n, r) => n + (r.wide ? 2 : [...r.text].length), 0)
  const bars = (line) => { let at = 0; const found = []; for (const c of line) { if ('│┌┐└┘├┤┬┴'.includes(c)) found.push(at); at += cells(c) } return found }
  const fixed = drawn.map(alignBoxes)
  ok(fixed.every((t) => new Set(t.split('\n').map(cells)).size === 1) && String(bars(fixed[1].split('\n')[5])) === String(bars(fixed[1].split('\n')[4])), '示意图：模型数错宽度时，内外边框都推回原列')
  ok(fixed.every((t, i) => t.replace(/ /g, '') === drawn[i].replace(/ /g, '') && alignBoxes(t) === t), '示意图：只增减空格，画对的图原样不动')
  const tight = alignBoxes('┌────┬─────────────────────┐\n│ 5  │ [ 新待办     ] [添加]│\n└────┴─────────────────────┘').split('\n')
  ok(new Set(tight.map(cells)).size === 1 && tight[1].includes('] [添加]│') && tight[1].startsWith('│ 5  │'), '示意图：文字紧贴边框时，从同一格的空白里借')
  const code = 'a │ b\nconst x = 1 | 2\n│ 单独一条 │'
  ok(alignBoxes(code) === code, '示意图：没有方框的内容不动')
  const many = form.parseQuestionOptions([{ label: 'a', recommended: true, preview: 'x' }, { label: 'b', recommended: true }], 'options', 'multi')
  ok(many.every((o) => o.recommended) && !many[0].preview, '选项：多选可以推荐几项，不带示意图')
  const longPreview = (preview) => { try { form.parseQuestionOptions([{ label: 'a', preview }], 'options', 'choice'); return false } catch (e) { return e instanceof form.QuestionFormError } }
  ok(longPreview('x'.repeat(2001)) && longPreview('x\n'.repeat(41) + 'x'), '选项：示意图超长拒绝')
  ok(!JSON.stringify(form.withoutPreviews([{ name: 'a', label: 'A', kind: 'choice', options: picked }])).includes('┌'), '回给模型的字段不带示意图')
  const bad = (raw) => { try { form.parseQuestionFields(raw); return false } catch (e) { return e instanceof form.QuestionFormError } }
  const choices = (count) => [{ name: 'a', label: 'x', kind: 'choice', options: Array.from({ length: count }, (_, i) => String(i + 1)) }]
  ok(!bad(choices(6)) && bad(choices(7)), '表单：单选最多 6 个选项')
  ok(bad([{ name: 'a', label: 'x', kind: 'range' }]) && bad([{ name: 'a', label: 'x' }, { name: 'a', label: 'y' }]) && bad([]), '表单：滑块缺范围、重名、空表单都拒绝')
  const answers = form.parseQuestionAnswers(fields, JSON.stringify({ side: '甲方', tags: ['价格', 3], deadline: '2026-10-20', budget: 99999, extra: 'x' }))
  ok(answers.side === '甲方' && answers.tags.length === 1 && answers.budget === 5000 && !('extra' in answers), '表单：答案按字段夹取，丢掉多余键')
  ok(form.parseQuestionAnswers(fields, 'not json') === null, '表单：答案无法解析视为未回答')
  ok(form.summarizeAnswers(fields, answers).startsWith('你是哪一方？：甲方 · 关注点：价格'), '表单：一行可读摘要')
  await build({ entryPoints: ['src/renderer/src/features/artifacts/chart-layout.ts'], outfile: 'out/test/chart-layout.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  const { spreadLabels } = await import(pathToFileURL('out/test/chart-layout.mjs').href)
  ok(spreadLabels([50, 10, 90], 14, 0, 120).join() === '50,10,90', '折线末端标注：不挤时原位不动')
  {
    const ends = spreadLabels([60, 61, 59], 14, 0, 120)
    const sorted = [...ends].sort((a, b) => a - b)
    ok(sorted[1] - sorted[0] >= 14 && sorted[2] - sorted[1] >= 14 && ends[2] < ends[0] && ends[0] < ends[1], '折线末端标注：挨得近时拉开且保持上下次序')
  }
  ok(spreadLabels([118, 119, 120], 14, 0, 120).every((v) => v <= 120) && spreadLabels([118, 119, 120], 14, 0, 120)[0] === 92, '折线末端标注：贴底时整体往上推')
  const weather = ['title: 墨尔本未来四天', 'items:', '  - label: 今天 11/27', '    value: 23.6° / 19.1°', '    hint: 中阵雨，98% 有雨', '  - label: 明天 11/28', '    value: 23.3° / 15.9°', '    hint: 雷雨，100% 有雨', '  - label: 11/29', '    value: 17.3° / 13.4°', '    hint: 毛毛雨，73%', '  - label: 11/30', '    value: 15.2° / 12.6°', '    hint: 小雨转凉，33%'].join('\n')
  const yamlStats = parseVisualBlock('yan-stats', weather)
  ok(yamlStats.ok && yamlStats.block.title === '墨尔本未来四天' && yamlStats.block.items.length === 4 && yamlStats.block.items[2].label === '11/29' && yamlStats.block.items[0].detail === '中阵雨，98% 有雨', `指标：模型写成 YAML 且用 hint 也能画出（实际样本）${yamlStats.ok ? '' : ' ' + yamlStats.error}`)
  ok(!parseVisualBlock('yan-stats', weather, { yaml: false }).ok, '流式中关闭 YAML，半截块不会先画出来')
  const yamlChart = parseVisualBlock('yan-chart', ['type: line', 'title: "气温: 最高"', 'unit: °C', 'labels: [11/27, 11/28, 11/29]', 'series:', '- name: 最高', '  values: [23.6, 23.3, 17.3]', 'source: Open-Meteo 20:30'].join('\n'))
  ok(yamlChart.ok && yamlChart.block.title === '气温: 最高' && yamlChart.block.series[0].values[2] === 17.3 && yamlChart.block.labels[1] === '11/28', `图表：YAML 行内数组、同缩进列表、引号与冒号${yamlChart.ok ? '' : ' ' + yamlChart.error}`)
  const yamlMeter = parseVisualBlock('yan-stats', 'items:\n  - label: 额度\n    value: 4.2 / 5\n    meter:\n      value: 4.2\n      max: 5\n    spark: [1, 2]')
  ok(yamlMeter.ok && yamlMeter.block.items[0].meter.max === 5 && yamlMeter.block.items[0].spark.length === 2, 'YAML 嵌套对象与数字')
  ok(!parseVisualBlock('yan-stats', '只是一句话').ok && !parseVisualBlock('yan-stats', '{ "items": [ { "label": "a"').ok && !parseVisualBlock('yan-stats', 'items:\n  - label: a\n     value: 1').ok, '普通文字、半截 JSON 与缩进错乱仍判无效')
  const pct = niceScale(94.3, '%'), money = niceScale(4.12), tiny = niceScale(0.37)
  ok(pct.max === 100 && pct.ticks.length === 5, '刻度：百分比封顶 100')
  ok(money.max === 5 && money.ticks.join() === '0,1,2,3,4,5', '刻度：4.12 → 0–5')
  ok(tiny.max >= 0.37 && tiny.ticks.length <= 6 && tiny.ticks[0] === 0, '刻度：小数范围')
}
