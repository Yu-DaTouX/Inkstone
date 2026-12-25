import { runSuite } from './lib/test-suite.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { transform } from 'esbuild'
import { sliceDeclaration } from './lib/source-slice.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  // 1. subagent-limits (dangerConfirmSummary)
  {
    const { dangerConfirmSummary: summary } = await compile('src/main/subagents.ts')
    const denied = summary({ decision: 'deny', feedback: '改用项目内路径' })
    ok(summary(true).allowed && summary(true).decision === 'allow' && summary(undefined).decision === 'no-answer' && !summary(undefined).allowed && !denied.allowed && denied.decision === 'deny' && denied.feedback === '改用项目内路径' && summary({ decision: 'no-answer' }).decision === 'no-answer', 'dangerConfirmSummary 决策与拒绝理由归类正确')
  }

  // 2. subagent-stop-intent (stopRun vs concurrent fail)
  {
    const source = await readFile('src/main/subagents.ts', 'utf8')
    const { code } = await transform(`class Fixture { ${sliceDeclaration(source, '  private async stopRun(')}\n${sliceDeclaration(source, '  private async fail(')}\n } globalThis.Fixture=Fixture`, { loader: 'ts' })
    const context = { pick: (zh) => zh, clearTimeout, Date }
    runInNewContext(code, context)
    const host = new context.Fixture(), snapshots = []
    const run = { id: 'r', status: 'running', error: '旧错误', rpc: {} }
    host.runs = new Map([['r', run]])
    host.emit = (cur) => snapshots.push({ status: cur.status, error: cur.error })
    host.finalize = async () => {}
    let closing = false
    run.rpc.command = async () => { assert.equal(run.status, 'cancelled'); throw new Error('abort fixture failure') }
    run.rpc.close = async () => { if (!closing) { closing = true; await host.fail('r', 'pi 子进程提前退出') } }
    await host.stopRun(run, false)
    ok(run.status === 'cancelled' && run.endReason === 'stopped' && run.error === undefined && run.latestActivity === '已停止' && snapshots.every((r) => r.status === 'cancelled' && r.error === undefined), 'stopRun 优先保留停止意图不被并发 fail 覆盖')
  }

  // 3. subagent-view & subagent-active-visibility (shared single compile)
  {
    const { dedupeRuns, selectSubagentRuns, subagentCost, subagentRunsForTurnScope, subagentScopeForView } = await compile('src/renderer/src/state/subagent-view.ts', { platform: 'neutral' })
    const run = (id, extra = {}) => ({ id, task: id, cwd: '/x', isolation: 'worktree', status: 'running', startedAt: 1, transcript: [], review: 'none', ...extra })
    const runs = [
      run('a', { parentSessionId: 'S', parentMessageId: 'm1' }),
      run('b', { parentSessionId: 'S' }),
      run('c', { parentSessionId: 'OTHER' }),
      run('d'),
      run('a', { parentSessionId: 'S', parentMessageId: 'm1', status: 'done' })
    ]
    const g = selectSubagentRuns(runs, { sessionIds: ['S'] })
    ok(g.attached.length === 1 && g.detached.length === 1 && g.foreign.length === 1 && g.unattributed.length === 1 && g.all.length === 2 && g.running === 1 && dedupeRuns(runs).filter((r) => r.id === 'a').length === 1 && g.all.find((r) => r.id === 'a')?.status === 'done', '子代理归属分组、去重与运行计数正确')
    const many = Array.from({ length: 20 }, (_, i) => run(`r${i}`, { parentSessionId: 'S', status: i % 2 === 0 ? 'running' : 'done' }))
    ok(selectSubagentRuns([run('e', { parentSessionId: 'CHILD' })], { sessionIds: ['S', 'CHILD'] }).detached.length === 1 && selectSubagentRuns([], { sessionIds: ['S'] }).all.length === 0 && selectSubagentRuns([...many, run('r0', { parentSessionId: 'S', status: 'done' })], { sessionIds: ['S'] }).all.length === 20, '会话链、空集合与 20 条去重正确')
    const costs = selectSubagentRuns([run('a', { parentSessionId: 'S', usage: { cost: 0.2 } }), run('b', { parentSessionId: 'S', usage: { cost: 0.3 } }), run('a', { parentSessionId: 'S', usage: { cost: 0.4 } }), run('f', { parentSessionId: 'OTHER', usage: { cost: 99 } }), run('inv', { parentSessionId: 'S', usage: { cost: Number.NaN } })], { sessionIds: ['S'] }).all
    ok(Math.abs(subagentCost(costs) - 0.7) < 1e-9 && subagentCost([run('s', { usage: { cost: 3 } }), run('s', { usage: { cost: 4 } })]) === 4 && subagentCost([run('bad', { usage: { cost: -1 } })]) === 0, '子代理费用汇总去重且忽略无效值')
    const scoped = [run('main-1', { parentSessionId: 'S', parentMessageId: 'm1' }), run('peer-1', { parentSessionId: 'PEER', parentMessageId: 'm1' }), run('nested', { parentRunId: 'main-1', parentMessageId: 'sub-m1' })]
    ok(subagentRunsForTurnScope(scoped, { sessionIds: [], parentRunIds: ['main-1'] }).map((r) => r.id).join() === 'nested' && subagentRunsForTurnScope(scoped, { sessionIds: ['PEER'] }).map((r) => r.id).join() === 'peer-1' && subagentRunsForTurnScope(scoped, { sessionIds: [] }).length === 0, '转录范围隔离正确')

    // active-visibility & subagentScopeForView
    const sessionWins = selectSubagentRuns([run('x', { parentSessionId: 'OTHER', parentRunId: 'R1' })], { sessionIds: ['S'], runIds: ['R1'] })
    const runnersAB = [{ id: 'rA', runId: 'rA', sessionId: 'A', sessionFile: 'C:\\proj\\a.jsonl' }, { id: 'rB', runId: 'rB', sessionId: 'B', sessionFile: 'c:/PROJ/b.jsonl' }]
    const scopeB = subagentScopeForView({ peekedSessionId: 'B', peekedPath: null, session: { sessionId: 'A', sessionFile: 'C:\\proj\\a.jsonl', conversationId: 'A-conv' }, runners: runnersAB })
    const pickedB = selectSubagentRuns([run('b-sid', { parentSessionId: 'B' }), run('b-legacy', { parentRunId: 'rB' }), run('a-sid', { parentSessionId: 'A' }), run('a-legacy', { parentRunId: 'rA' }), run('foreign', { parentSessionId: 'OTHER', parentRunId: 'rB' })], scopeB).all.map((r) => r.id)
    const scopeA = subagentScopeForView({ peekedSessionId: null, peekedPath: null, session: { sessionId: 'A', conversationId: 'A-conv' }, runners: runnersAB })
    const scopePath = subagentScopeForView({ peekedSessionId: null, peekedPath: null, session: { sessionId: 'X', sessionFile: 'C:\\Proj\\B.jsonl\\' }, runners: runnersAB })
    const scopePending = subagentScopeForView({ peekedSessionId: null, peekedPath: 'C:/PROJ/B.jsonl', session: null, runners: runnersAB })
    ok(sessionWins.foreign.length === 1 && sessionWins.all.length === 0 && scopeB.sessionIds.join() === 'B' && scopeB.runIds?.join() === 'rB' && pickedB.sort().join() === 'b-legacy,b-sid' && scopeA.sessionIds.includes('A-conv') && scopePath.runIds?.[0] === 'rB' && scopePending.sessionIds.length === 0 && scopePending.runIds?.[0] === 'rB', 'subagentScopeForView 视图切换、路径归一与旧记录兜底归属正确')
  }
})
