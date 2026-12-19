import './lib/test-isolate.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { feedbackLogPreview } = await compile('src/main/feedback-log.ts')
  const { cleanFeedbackRequest, FEEDBACK_LOG_MAX_CHARS, FEEDBACK_LOG_MAX_LINES } = await compile('src/shared/telemetry.ts')
  const { feedbackIssueUrl, feedbackPlainText } = await compile('src/renderer/src/features/feedback/feedback-fallback.ts')

  const dir = join(process.env.YAN_DATA_DIR, 'feedback-logs')
  mkdirSync(dir, { recursive: true })
  const file = (day) => join(dir, `${day}.log`)
  const now = new Date('2026-12-19T10:00:00Z')
  const home = 'C:\\Users\\Alice'
  writeFileSync(file('2026-12-18'), Array.from({ length: 300 }, (_, i) => `y${i}`).join('\n') + '\n')
  writeFileSync(file('2026-12-19'), [...Array.from({ length: 250 }, (_, i) => `t${i}`), 'open C:\\Users\\Alice\\proj\\a.ts', 'key sk-live-abcdef1234567890'].join('\n') + '\n')
  const preview = feedbackLogPreview(now, home, 'Alice', file)
  const lines = preview.text.split('\n')
  ok(preview.lines === FEEDBACK_LOG_MAX_LINES && lines.length === FEEDBACK_LOG_MAX_LINES, '最多带 400 行', preview.lines)
  ok(lines[0] === 'y152' && lines.at(-3) === 't249', '今天不够时补上昨天的末尾，顺序按时间', lines[0])
  ok(!preview.text.includes('Alice') && preview.text.includes('~\\proj'), '主目录换成 ~，不带用户名', lines.at(-2))
  ok(!preview.text.includes('abcdef1234567890'), '密钥再遮一遍', lines.at(-1))

  writeFileSync(file('2026-12-19'), 'x'.repeat(200_000) + '\nlast line\n')
  const big = feedbackLogPreview(now, home, 'Alice', file)
  ok(big.text.split('\n').at(-1) === 'last line' && big.text.length < 100 * 1024 + 2000, '大文件只读末尾，不读整份', big.text.length)

  const empty = feedbackLogPreview(new Date('2001-01-02T00:00:00Z'), home, 'Alice', file)
  ok(empty.text === '' && empty.lines === 0, '没有日志文件时返回空')

  ok(cleanFeedbackRequest({ message: 'hi', log: '  a\nb ' })?.log === 'a\nb', '反馈可以带日志文本')
  ok(!('log' in cleanFeedbackRequest({ message: 'hi', log: '   ' })), '空日志省略')
  ok(cleanFeedbackRequest({ message: 'hi', log: 'x'.repeat(FEEDBACK_LOG_MAX_CHARS + 1) }) === null && cleanFeedbackRequest({ message: 'hi', log: 3 }) === null, '超长或非文本日志拒绝')

  const plain = feedbackPlainText({ message: ' 崩了 ', contact: 'a@b.c', env: '版本 0.20.3 · Win32', logHeading: '运行日志', log: 'L1\nL2' })
  ok(plain === '崩了\n---\n版本 0.20.3 · Win32\na@b.c\n\n运行日志:\n```\nL1\nL2\n```', '复制的纯文本含正文、版本、联系方式和日志', plain)
  ok(!feedbackPlainText({ message: 'x', env: 'e', logHeading: 'h' }).includes('```'), '不带日志时没有日志段')

  const url = feedbackIssueUrl('https://github.com/Yu-DaTouX/Inkstone', '标题行\n' + '长'.repeat(2000), 'env')
  const parsed = new URL(url)
  ok(parsed.pathname === '/Yu-DaTouX/Inkstone/issues/new' && parsed.searchParams.get('title') === '标题行', 'GitHub 新 issue 带第一行作标题', parsed.searchParams.get('title'))
  ok(url.length < 8000 && parsed.searchParams.get('body').endsWith('…\n\n---\nenv\n'), '正文截短，网址不超长', url.length)
  ok(feedbackIssueUrl('', 'x', 'e') === null && feedbackIssueUrl('https://evil.test/a/b', 'x', 'e') === null, '仓库地址不是 GitHub 时不给链接')
})
