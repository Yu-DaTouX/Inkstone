import './lib/test-isolate.mjs'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const m = await importTestBundle({
    stdin: {
      contents: `
        export * from './src/shared/reply-guards'
        export { withoutRedundantReplies } from './src/renderer/src/features/session/effective-messages'
        export { visibleMessage } from './src/shared/session-search-text'
      `,
      resolveDir: process.cwd(),
      loader: 'ts'
    }
  })

  // 静默哨兵
  ok(m.isNoOutputReply('(no output)'), '识别标准 (no output)')
  ok(m.isNoOutputReply('（无输出）。'), '识别中文括号 （无输出）')
  ok(m.isNoOutputReply('**"nothing to report"**'), '识别带粗体与引号的静默哨兵')
  ok(!m.isNoOutputReply('lint 通过，没有警告（无输出）') && !m.isNoOutputReply('我检查完了，暂无需打扰。(no output)'), '带内容的回复只是末尾写了无输出，不能整条隐藏')
  ok(!m.isNoOutputReply('Linter ran cleanly (no output from eslint).'), '不误伤正常解释句 (no output from eslint)')

  // 近重复回复
  ok(
    m.isRepeatedReply(
      '已经完成了全部单元测试，并且类型检查和架构边界检查都全部通过了。',
      '**已经完成了全部单元测试**，并且类型检查和架构边界检查都全部通过了！',
      30_000
    ),
    '10 分钟内换标点复述同一结论判为重复'
  )
  ok(
    !m.isRepeatedReply('迁移脚本已经执行成功，共更新 128 行', '迁移脚本没有执行成功，共更新 0 行', 5000) &&
    !m.isRepeatedReply('这个操作会删除远端分支，可以继续执行', '这个操作会删除远端分支，不可以继续执行', 5000) &&
    !m.isRepeatedReply('压缩后的安装包大小一共是 1.5 GB', '压缩后的安装包大小一共是 15 GB', 5000),
    '更正过的回复（换词、加「不」、改数字）都要显示'
  )
  ok(!m.isRepeatedReply('好的', '好的', 1000), '短回复（如“好的”）允许重复不抑制')
  ok(
    !m.isRepeatedReply(
      '已经完成了全部单元测试，并且类型检查和架构边界检查都全部通过了。',
      '已经完成了全部单元测试，并且类型检查和架构边界检查都全部通过了。',
      20 * 60_000
    ),
    '超过 10 分钟时间窗不判重'
  )
  ok(
    !m.isRepeatedReply(
      '已经完成了全部单元测试。',
      '已经完成了全部单元测试。另外我还顺手把压缩归档和浏览器诊断码也都接好了，并补齐了回归用例。',
      5000
    ),
    '引用前文后补充了大量新信息时不判重'
  )

  // effective-messages 过滤验证
  const filtered = m.withoutRedundantReplies([
    { id: '1', role: 'user', text: '巡检一下' },
    { id: '2', role: 'assistant', text: '（无输出）' },
    { id: '3', role: 'assistant', text: '已经完成了全部单元测试，并且类型检查和架构边界检查都全部通过了。', timestamp: 1000 },
    { id: '4', role: 'assistant', text: '已经完成了全部单元测试，并且类型检查和架构边界检查都全部通过了！', timestamp: 5000 },
    { id: '5', role: 'assistant', text: '已经完成了全部单元测试，并且类型检查和架构边界检查都全部通过了。', timestamp: 6000, toolCalls: [{ id: 'tc1', name: 'bash' }] }
  ])
  ok(filtered.map((x) => x.id).join(',') === '1,3,5', '过滤静默哨兵与纯文本复述气泡，但保留带工具调用的消息')

  // FTS 过滤静默哨兵
  const fts = m.visibleMessage(JSON.stringify({ timestamp: '2026-12-25T12:00:00Z', message: { role: 'assistant', content: '（无输出）' } }))
  ok(fts === null, 'FTS 索引跳过纯静默哨兵回复')
})
