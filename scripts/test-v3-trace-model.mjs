#!/usr/bin/env node
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { traceRounds, traceRoundStats } = await compile('src/renderer/src/features/workbench/trace-model.ts')
  const call = (id, extra = {}) => ({ id, name: 'bash', status: 'ok', args: {}, ...extra })
  const rounds = traceRounds([
    { id: 'ctx', role: 'note', text: 'Context' },
    { id: 'first', role: 'user', text: 'First request' },
    { id: 'a', role: 'assistant', text: '', toolCalls: [call('outer')] },
    { id: 'b', role: 'assistant', text: 'Finished', toolCalls: [call('inner', { parentToolCallId: 'outer', status: 'error', startedAt: 1000, endedAt: 1330 })] },
    { id: 'second', role: 'user', text: '', images: [{}] }
  ])
  ok(rounds.map((round) => round.number).join() === '0,1,2', '保留会话开头的上下文，轮次按用户消息分组')
  ok(rounds[1].messageIds.join() === 'first,a,b', '从只含工具或含回复的助手消息都能找到轮次')
  const nested = rounds[1].events.find((event) => event.call?.id === 'inner')
  ok(nested?.depth === 1 && nested.failed && nested.ms === 330 && nested.messageId === 'b', '保留跨消息子调用、失败和原始定位')
  ok(rounds[1].events.find((event) => event.call?.id === 'outer')?.ms === null, '不补造未记录的工具耗时')
  ok(rounds[2].events[0].kind === 'user', '纯附件输入仍然保留轮次')

  const stats = traceRoundStats(rounds[1])
  ok(stats.steps === 1 && stats.failed === 1 && stats.ms === null && stats.question === 'First request', '轮摘要：顶层步数、失败数、提问；子调用耗时不重复累计')

  const [timed] = traceRounds([
    { id: 'measured', role: 'assistant', text: '', thinking: 'plan', thinkingMs: 3200, elapsedMs: 783000 },
    { id: 'mixed', role: 'assistant', text: 'Progress', thinking: 'check', thinkingMs: 4500, elapsedMs: 800000 },
    { id: 'missing', role: 'assistant', text: '', thinking: 'history', elapsedMs: 815000 },
    { id: 'live', role: 'assistant', text: '', thinkingLive: true, thinkingMs: 4500, elapsedMs: 825000 },
    { id: 'recorded-empty', role: 'assistant', text: '', thinkingEmpty: true, elapsedMs: 830000 }
  ])
  const durations = timed.events.map(({ kind, ms }) => [kind, ms])
  ok(JSON.stringify(durations) === JSON.stringify([['thinking', 3200], ['thinking', 4500], ['assistant', null], ['thinking', null], ['thinking', null], ['thinking', null]]), '仅使用已结束的实测思考耗时，正文和缺记录的思考不借用回合累计时间', JSON.stringify(durations))
  ok(timed.events[1].messageId === 'mixed' && timed.events[2].messageId === 'mixed', '思考和正文拆行后还可定位到同一原消息')
})
