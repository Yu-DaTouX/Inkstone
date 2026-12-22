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
  const { recapYear, recapMonths, letterPrompt, clock } = await compile('src/renderer/src/features/recap/recap-format.ts')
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
  const prompt = letterPrompt({ ...recap, words: [{ text: '提交', count: 6 }] }, 'zh-CN')
  ok(prompt.includes('提交 6') && prompt.includes('写下 4 句话') && !prompt.includes('第二天又一句') && !/undefined|null|false/.test(prompt), '提示词只带统计数字与常用词，不带原文')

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
