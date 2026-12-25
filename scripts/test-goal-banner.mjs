import './lib/test-isolate.mjs'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const m = await importTestBundle({
    stdin: {
      contents: `export * from './src/shared/goal-banner'`,
      resolveDir: process.cwd(),
      loader: 'ts'
    }
  })

  // 空会话预埋目标
  let goal = m.createSessionGoal({
    id: 'g1',
    sessionId: null,
    title: '修完所有 typecheck 报错并跑绿单测',
    maxChecks: 3,
    maxTokens: 100_000,
    baselineTokens: 0
  })
  ok(m.evaluateGoalBudget(goal, 0).status === 'pending', '空会话预埋目标处于 pending 状态')

  // 首条消息建立会话后自动绑定，基线 Token 被扣除
  goal = m.bindPendingGoal(goal, 'sess-1', 20_000)
  ok(goal.sessionId === 'sess-1' && goal.baselineTokens === 20_000, '绑定正式会话并记录基线 Token')
  ok(m.evaluateGoalBudget(goal, 50_000).usedTokens === 30_000, '准确计算增量消耗 Token')
  ok(m.evaluateGoalBudget(goal, 50_000).status === 'active', '未超预算时为 active')

  // 触及 Token 预算上限
  const over = m.evaluateGoalBudget(goal, 130_000)
  ok(over.status === 'budget_reached' && over.overTokens === true, '超 Token 预算触发 budget_reached 闸门')

  // 提高预算后恢复 active
  goal = m.raiseGoalBudget(goal, 5, 200_000)
  ok(m.evaluateGoalBudget(goal, 130_000).status === 'active', '提高预算后恢复 active')

  // 检查次数触及上限
  for (let i = 0; i < 8; i += 1) goal = m.recordGoalCheck(goal)
  ok(m.evaluateGoalBudget(goal, 130_000).overChecks === true && m.evaluateGoalBudget(goal, 130_000).status === 'budget_reached', '检查次数达上限同样触发 budget_reached')
})
