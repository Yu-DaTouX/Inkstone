import './lib/test-isolate.mjs'
import { fileURLToPath } from 'node:url'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { contextUsageSummary, contextPaneData, autoCompactDistance } = await compile(
    fileURLToPath(new URL('../src/renderer/src/features/workbench/context-pane-view.ts', import.meta.url))
  )
  const model = { provider: 'fake', id: 'fake-model', contextWindow: 400_000 }
  const lastCompaction = { status: 'completed', startedAt: 100, endedAt: 200, afterTokens: 24_000 }
  const session = { model, lastCompaction }
  const stats = { contextUsage: { tokens: null, contextWindow: 400_000, percent: null, modelKey: 'fake/fake-model' } }
  const before = JSON.stringify({ session, stats })
  const summary = contextUsageSummary(session, stats, 100_000)
  ok(summary.known && summary.tokens === 24_000, '压缩后待回报时仍显示 pi 给出的上下文估算')
  ok(summary.estimated === true && summary.afterCompactUnknown === false, '估算显式标记，不再作为空值隐藏')
  ok(summary.percent === 24 && summary.windowSize === 100_000, '估算仍使用当前自动压缩上限计算百分比')
  ok(autoCompactDistance(summary, true)?.remaining === 76_000, '剩余空间与压缩后的估算一致')
  ok(JSON.stringify({ session, stats }) === before, '仅作显示回退，不改写原生统计或会话状态')

  const data = contextPaneData({ session, stats, messages: [] })
  ok(data.usage.estimated && data.slices.reduce((sum, row) => sum + row.tokens, 0) === 24_000, '侧栏与上下文详情使用同一估算口径')

  for (const tokens of [0, 31_000]) {
    const measured = contextUsageSummary(session, { contextUsage: { ...stats.contextUsage, tokens } }, 100_000)
    ok(measured.known && measured.tokens === tokens && !measured.estimated, `下一次实际用量 ${tokens} 优先于旧估算`)
  }
  const oldModel = contextUsageSummary(session, { contextUsage: { ...stats.contextUsage, modelKey: 'fake/other' } })
  ok(!oldModel.known && !oldModel.estimated, '旧模型的统计不借压缩估算冒充当前模型用量')
  ok(!contextUsageSummary(session, null).known, '没有当前模型统计时不凭历史压缩记录填数')
  ok(!contextUsageSummary({ ...session, model: { ...model, contextWindow: 0 } }, { contextUsage: { ...stats.contextUsage, contextWindow: 0 } }).known, '窗口未知时不显示百分比')

  for (const afterTokens of [undefined, null, -1, NaN, Infinity, '24000']) {
    const unknown = contextUsageSummary({ ...session, lastCompaction: { ...lastCompaction, afterTokens } }, stats)
    ok(!unknown.known && !unknown.estimated && unknown.afterCompactUnknown, `无有效压缩后估算时继续保持未知：${String(afterTokens)}`)
  }
  const empty = contextUsageSummary({ ...session, lastCompaction: { ...lastCompaction, afterTokens: 0 } }, stats)
  ok(empty.known && empty.tokens === 0 && empty.estimated, '有效的零估算不会被当成缺失值')

  for (const status of ['running', 'failed', 'cancelled', 'declined']) {
    const unknown = contextUsageSummary({ ...session, lastCompaction: { ...lastCompaction, status } }, stats)
    ok(!unknown.known && !unknown.estimated, `${status} 压缩不能提供已完成的上下文估算`)
  }
  const backfilled = contextUsageSummary({ ...session, lastCompaction: { ...lastCompaction, afterTokens: 26_500, afterMeasured: true } }, stats)
  ok(backfilled.known && backfilled.tokens === 26_500 && backfilled.estimated, 'pi 仍未回报（如压缩后首个回复被中止）时沿用已回填的压缩后用量并标为估算，而不是隐藏')
  const backfilledMeasured = contextUsageSummary({ ...session, lastCompaction: { ...lastCompaction, afterTokens: 26_500, afterMeasured: true } }, { contextUsage: { ...stats.contextUsage, tokens: 30_000 } })
  ok(backfilledMeasured.tokens === 30_000 && !backfilledMeasured.estimated, 'pi 回报实际值后以实际值为准')
  const otherModelBackfilled = contextUsageSummary({ ...session, lastCompaction: { ...lastCompaction, afterMeasured: true } }, { contextUsage: { ...stats.contextUsage, modelKey: 'fake/other' } })
  ok(!otherModelBackfilled.known, '回填值同样不跨模型冒充')
  const recent = contextUsageSummary({ ...session, lastCompaction: { ...lastCompaction, afterTokens: 10_000 } }, stats)
  ok(recent.tokens === 10_000 && recent.estimated, '再次压缩后采用最新估算，不保留旧压缩前占用')

  const reopenedStats = { contextUsage: { ...stats.contextUsage, compactedEstimate: 30_000 } }
  const reopenedSession = { model }
  const reopenedBefore = JSON.stringify({ reopenedSession, reopenedStats })
  const reopened = contextUsageSummary(reopenedSession, reopenedStats, 100_000)
  ok(reopened.known && reopened.tokens === 30_000 && reopened.estimated && !reopened.afterCompactUnknown, '重新打开已压缩会话：没有 lastCompaction 时用主进程的压缩后估算')
  ok(JSON.stringify({ reopenedSession, reopenedStats }) === reopenedBefore, '重新打开的估算只作显示，不写回 lastCompaction')
  const reopenedPane = contextPaneData({ session: reopenedSession, stats: reopenedStats, messages: [] })
  ok(reopenedPane.usage.estimated && reopenedPane.usage.tokens === 30_000, '上下文详情与输入框环同口径')
  for (const status of ['running', 'failed', 'cancelled']) {
    const s = contextUsageSummary({ model, lastCompaction: { status, startedAt: 1 } }, reopenedStats)
    ok(s.known && s.tokens === 30_000, `重新打开后又有 ${status} 压缩时仍显示文件中最近一次压缩的估算`)
  }
  ok(contextUsageSummary(session, reopenedStats, 100_000).tokens === 24_000, '本进程的压缩估算优先于主进程补算值')
  ok(contextUsageSummary(reopenedSession, { contextUsage: { ...reopenedStats.contextUsage, tokens: 8_000 } }).tokens === 8_000, '实际用量优先于补算值')
  ok(!contextUsageSummary(reopenedSession, { contextUsage: { ...reopenedStats.contextUsage, modelKey: 'fake/other' } }).known, '旧模型的补算值不冒充当前模型')
  for (const compactedEstimate of [-1, NaN, '30000']) {
    const s = contextUsageSummary(reopenedSession, { contextUsage: { ...stats.contextUsage, compactedEstimate } })
    ok(!s.known && s.afterCompactUnknown, `无效补算值保持未知：${String(compactedEstimate)}`)
  }

  const { compactedContextEstimate, needsCompactedEstimate } = await compile(fileURLToPath(new URL('../src/main/compaction.ts', import.meta.url)))
  ok(compactedContextEstimate([{ role: 'user', content: 'abcd' }]) === undefined, '上下文里没有压缩摘要时不补算')
  ok(compactedContextEstimate(null) === undefined, '取不到消息时不补算')
  ok(compactedContextEstimate([
    { role: 'compactionSummary', summary: 'a'.repeat(9) },
    { role: 'bashExecution', command: 'ls', output: 'x'.repeat(100), excludeFromContext: true },
    { role: 'toolResult', content: [{ type: 'text', text: 'abcd' }] }
  ]) === 3 + 1, '按 pi 口径逐条 chars/4 取整，排除不进上下文的 bash')
  ok(needsCompactedEstimate(null, null) && needsCompactedEstimate(null, { status: 'failed' }), 'pi 报 null 且无本进程完成的压缩时需要补算')
  ok(!needsCompactedEstimate(null, { status: 'completed', afterTokens: 1 }) && !needsCompactedEstimate(5, null), '已有压缩估算或实际用量时不补算')

  const { estimateCompactedAntigravityContext } = await compile(fileURLToPath(new URL('../src/main/antigravity-compact.ts', import.meta.url)))
  const agMessages = [
    { id: 'm1', entryId: 'e1', role: 'user', text: 'a'.repeat(400), timestamp: 10 },
    { id: 'm2', entryId: 'e2', role: 'assistant', text: 'b'.repeat(40), timestamp: 20 }
  ]
  ok(estimateCompactedAntigravityContext('s'.repeat(80), agMessages, { firstKeptEntryId: 'e2', compactedAt: 30 }) === 20 + 10, 'Antigravity 重新打开：摘要 + 保留消息估算')
  ok(estimateCompactedAntigravityContext('s'.repeat(80), agMessages, { firstKeptEntryId: 'compaction-entry', compactedAt: 15 }) === 20 + 10, 'Antigravity 无保留消息时按压缩时间取其后的消息')
  ok(estimateCompactedAntigravityContext(undefined, agMessages, { compactedAt: 15 }) === undefined, 'Antigravity 没有摘要时不补算')
})
