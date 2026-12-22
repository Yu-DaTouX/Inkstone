import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testModulePlugin } from './lib/test-module-stubs.mjs'
import { runSuite } from './lib/test-suite.mjs'

const electronStub = testModulePlugin('electron-stub', {
  namespace: 'stub',
  imports: [[/^electron$/, 'electron']],
  load: () => ({ loader: 'js', contents: 'export const app = { getPath: () => process.env.YAN_DATA_DIR, getLocale: () => "zh-CN", isPackaged: false, getVersion: () => "0.0.0" }; export const safeStorage = { isEncryptionAvailable: () => false }' })
})

await runSuite(import.meta.url, async (ok, compile) => {
  const { buildYearRecap, recapWords, recapPhrases } = await compile('src/shared/year-recap.ts')
  const { visibleMessage } = await compile('src/shared/session-search-text.ts')
  const { recapYear, recapMonths, clock } = await compile('src/renderer/src/features/recap/recap-format.ts')
  const { letterPrompt, splitLetter, deedsOf } = await compile('src/renderer/src/features/recap/letter-prompt.ts')
  const at = (month, day, hour, minute = 0) => new Date(2026, month - 1, day, hour, minute).getTime()
  const say = (time, text, session = 1) => ({ at: time, text, session })
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

  ok(buildYearRecap({ year: 2026, messages: [], replies: 0 }) === null, '没有消息就没有年度总结')

  const recap = buildYearRecap({
    year: 2026,
    replies: 9,
    messages: [
      say(at(3, 4, 9), '第三天', 2),
      say(at(3, 1, 10), '第一天'),
      say(at(3, 2, 10), '第二天'),
      say(at(3, 2, 11), '第二天又一句'),
      say(at(3, 2, 11), '第二天又一句', 7)
    ]
  })
  ok(recap.messages === 4 && recap.sessions === 2, '分叉带走的同一句只算一次')
  ok(recap.from === '2026-03-01' && recap.to === '2026-03-04' && recap.days.length === 4 && recap.days[2].count === 0, '每天一格，空的日子补零')
  ok(recap.activeDays === 3 && recap.longestStreak === 2, '活跃天数与最长连续天数')
  ok(same(recap.busiest, { date: '2026-03-02', count: 2 }), '最忙的一天')
  ok(recap.hours[10] === 2 && recap.hours[11] === 1 && recap.hours[9] === 1, '时段按本地小时')
  ok(recap.latest === null, '只在白天说话就没有熬夜')

  const nights = buildYearRecap({
    year: 2026,
    replies: 0,
    messages: [
      say(at(5, 1, 23), '晚上'), say(at(5, 2, 1, 30), '还没睡'), say(at(5, 2, 3, 40), '睡了'),
      say(at(5, 2, 12), '醒了'),
      say(at(5, 4, 7), '早起'), say(at(5, 4, 12), '中午')
    ]
  })
  ok(same(nights.latest, { date: '2026-05-02', minutes: 220 }), '最晚一次取停下来歇息前的那句，早起不算')

  const repeat = (text, n) => Array.from({ length: n }, () => text)
  const words = recapWords([...repeat('这个子代理提交一下 `内部变量` https://example.com/路径', 4), ...repeat('提交 提交 提交', 2)])
  const count = (text) => words.find((word) => word.text === text)?.count
  ok(count('提交') === 6, '一句里重复的词只算一次')
  ok(count('子代理') === 4 && count('代理') === undefined, '总是连着出现的两段合成一个词')
  ok(!words.some((word) => ['这个', '一下', '变量', 'example', '路径'].includes(word.text)), '虚词、代码与网址不进词频')
  ok(recapWords(repeat('罕见词汇', 2)).length === 0, '出现太少的词不列')
  ok(same(recapPhrases([...repeat('继续。', 3), ...repeat('继续', 2), ...repeat('/clear', 5), ...repeat('？？', 5)]), [{ text: '继续', count: 5 }]), '口头禅合并句尾标点，跳过命令与纯标点')

  const roleOf = (content) => visibleMessage(JSON.stringify({ type: 'message', message: { role: 'user', content } }))?.role
  ok(roleOf('<subagent-notification id="a" status="done">\n旧格式') === 'notice' && roleOf('继续') === 'user', '自动通知不算用户说的话')

  ok(recapYear(new Date(2027, 0, 3)) === 2026 && recapYear(new Date(2026, 11, 22)) === 2026, '一月回望上一年')
  ok(same(recapMonths(nights.days.concat({ date: '2026-06-01', count: 5 })).map((m) => [m.month, m.count]), [['2026-05', 6], ['2026-06', 5]]), '按月合计')
  ok(clock(545, 'zh-CN') === '早上 9:05' && clock(220, 'zh-CN') === '凌晨 3:40' && clock(220, 'en-US') === '3:40 am', '时刻补零并带上凌晨或早上')
  const { joinMaterial, indexMaterial, pickQuotes, spokenQuote } = await compile('src/main/year-material.ts')
  ok(spokenQuote('看看 E:\\work\\a.ts 和 https://x.dev/y 吧\n```js\nlet a\n```') === '看看 和 吧', '原句去掉路径、网址和代码')
  ok(spokenQuote('/compact') === null && spokenQuote('api_key=sk-abcdefghijklmnopqrstuvwxyz0123456789') === null, '命令和疑似密钥整句不要')
  const crowd = Array.from({ length: 90 }, (_, i) => say(at(5, 1 + (i % 20), 10, i % 60), `五月里说的第 ${i} 句话`))
  const quotes = pickQuotes([say(at(3, 1, 10), '三月只说过这一句'), ...crowd], 12)
  const perDay = Math.max(...Object.values(Object.groupBy(quotes, (quote) => new Date(quote.at).toDateString())).map((list) => list.length))
  ok(quotes[0].text === '三月只说过这一句' && quotes.length >= 11 && quotes.length <= 13 && perDay <= 3, '冷清的月份也留得下原句，忙的日子不独占')
  const spoken = [say(at(3, 1, 10), '第一天就开始写了'), say(at(3, 2, 10), '第二天终于好了！', 2), say(at(3, 2, 11), '再看一眼', 2)]
  const listed = [
    { path: 'a', cwd: 'E:/w/alpha', title: '起步', model: 'x/one', projectId: 'p1' },
    { path: 'b', cwd: 'E:/w/beta', title: '收尾', model: 'x/two' }
  ]
  const material = joinMaterial({ ...indexMaterial(spoken, buildYearRecap({ year: 2026, replies: 0, messages: spoken })), paths: { 1: 'a', 2: 'b' } }, listed, [{ id: 'p1', name: '甲' }])
  ok(same(material.projects.map((p) => [p.name, p.messages]), [['beta', 2], ['甲', 1]]) && material.moments.first.text === '第一天就开始写了', '会话接上项目名，按句数排')

  const prompt = letterPrompt({ recap: { ...recap, words: [{ text: '提交', count: 6 }] }, material, memory: ['喜欢短句'] }, 'zh-CN')
  ok(['提交 6', '写下 4 句话', '第二天终于好了！', '收尾 · beta · 2', '- 喜欢短句'].every((part) => prompt.includes(part)) && !/undefined|null|false/.test(prompt), '写信的提示词带上统计、原句、会话和记忆')

  const parts = splitLetter('<letter>\n你好\n\n砚\n</letter>\n<deeds>\n1. 9月 | 起步 | 写下第一句\n- 10月｜搬家｜换了新窗口\n收尾 | 只有两格\n</deeds>\n<wishes>\n- 早点睡\n慢慢写</wishes>')
  ok(parts.letter === '你好\n\n砚' && same(parts.deeds.map((deed) => deed.title), ['起步', '搬家', '收尾']) && parts.deeds[0].when === '9月' && same(parts.wishes, ['早点睡', '慢慢写']), '一次回答拆成信、大事和祝福')
  ok(same(splitLetter('只写了信'), { letter: '只写了信', deeds: [], wishes: [] }) && splitLetter('<letter>没写完就断了').letter === '没写完就断了', '没按格式写时整段都当信')
  ok(same(deedsOf([], material, 'zh-CN', '聊了 {n} 句').map((deed) => [deed.title, deed.note]), [['收尾', 'beta · 聊了 2 句'], ['起步', '甲 · 聊了 1 句']]), '没有模型写的大事时用聊得最久的会话')

  const { treemap } = await compile('src/renderer/src/features/recap/recap-format.ts')
  const cells = treemap([500, 120, 60, 3, 1])
  ok(cells.length === 5 && Math.abs(cells.reduce((sum, cell) => sum + cell.width * cell.height, 0) - 1) < 1e-9 && treemap([]).length === 0, '色块铺满整张图')

  const { createWheelTurner } = await compile('src/renderer/src/features/recap/recap-wheel.ts')
  const spin = (events) => { const turner = createWheelTurner(); return events.map(([now, delta]) => turner(delta, now)).filter(Boolean) }
  ok(same(spin([[1000, 100], [1100, 100], [2000, 100], [3000, -100]]), [1, 1, -1]), '滚轮一格翻一页，锁定期内多滚的不算')
  const glide = Array.from({ length: 140 }, (_, i) => [1000 + i * 16, 60 * 0.97 ** i])
  ok(same(spin(glide), [1]), '触控板一次甩动的惯性只翻一页')
  ok(same(spin([[1000, 5], [1016, 6], [1032, 5]]), []), '轻轻蹭到不翻页')

  const { inviteYear } = await compile('src/renderer/src/features/recap/recap-invite.ts')
  const december = new Date(2026, 11, 24)
  ok(inviteYear(december, '0.21.0', null) === 2026, '更新到带贺卡的版本后送出')
  ok(inviteYear(december, '0.21.0', { version: '0.21.0' }) === null, '没有更新就不送')
  ok(inviteYear(december, '0.21.1', { version: '0.21.0', year: 2026 }) === null, '同一年只送一次')
  ok(inviteYear(new Date(2027, 0, 5), '0.22.0', { version: '0.21.0' }) === 2026, '一月更新送上一年的')
  ok(inviteYear(new Date(2027, 5, 1), '0.23.0', { version: '0.21.0' }) === null, '年中更新不送')

  const dir = mkdtempSync(join(tmpdir(), 'yan-recap-'))
  const { createSessionIndex } = await compile('src/main/session-index.ts')
  const index = createSessionIndex({ sessionsDir: join(dir, 'sessions'), indexFile: join(dir, 'index.db') })
  try {
    mkdirSync(join(dir, 'sessions', 'p'), { recursive: true })
    const line = (role, time, content) => JSON.stringify({ type: 'message', timestamp: new Date(time).toISOString(), message: { role, content } })
    writeFileSync(join(dir, 'sessions', 'p', 's.jsonl'), `${[
      JSON.stringify({ type: 'session', id: 's' }),
      line('user', at(6, 1, 9), '今年的话'),
      line('assistant', at(6, 1, 9, 1), '回复'),
      line('user', at(6, 1, 9, 2), '<subagent-notification id="a" status="done">\n通知'),
      line('user', new Date(2025, 11, 31, 23).getTime(), '去年的话')
    ].join('\n')}\n`)
    const indexed = await index.recap(2026)
    ok(indexed?.messages === 1 && indexed.replies === 1 && indexed.sessions === 1, '从索引库统计：只算当年、剔除通知')
    ok((await index.recap(2020)) === null, '没有记录的年份返回空')
    ok((await index.search('通知', 10)).hits.length === 1, '通知仍能搜到')
  } finally {
    index.close()
    rmSync(dir, { recursive: true, force: true })
  }

  const { writeYearLetter, cancelYearLetter } = await compile('src/main/year-letter.ts', { plugins: [electronStub] })
  let sent = null
  const done = await writeYearLetter({ model: 'a/b', prompt: '写' }, async (request) => { sent = request; return { text: '寄语', model: 'a/b' } })
  ok(done.ok && done.text === '寄语' && sent.model === 'a/b' && sent.prompt === '写', '按所选模型发送提示词')
  const failed = await writeYearLetter({ model: 'a/b', prompt: '写' }, async () => { throw new Error('额度不足') })
  ok(!failed.ok && failed.error === '额度不足' && !failed.cancelled, '失败带回原因')
  const waiting = writeYearLetter({ model: 'a/b', prompt: '写' }, (request) => new Promise((_, fail) => request.signal.addEventListener('abort', () => fail(new Error('停')))))
  await new Promise((r) => setTimeout(r, 200))
  cancelYearLetter()
  ok(!(await waiting).ok, '停笔会中断调用')
})
