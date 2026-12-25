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

  let goal = m.createSessionGoal({ id: 'g1', sessionId: null, title: '  修完所有 typecheck 报错并跑绿单测  ' })
  ok(goal.title === '修完所有 typecheck 报错并跑绿单测', '目标标题去掉首尾空白')
  ok(m.goalStatus(goal) === 'pending', '空会话预埋目标处于 pending 状态')

  goal = m.bindPendingGoal(goal, 'sess-1')
  ok(goal.sessionId === 'sess-1' && m.goalStatus(goal) === 'active', '首条消息后绑定会话并生效')
  ok(m.bindPendingGoal(goal, 'sess-2').sessionId === 'sess-1', '已绑定的目标不会换会话')

  ok(m.goalStatus({ ...goal, paused: true }) === 'paused', '暂停后为 paused')
  ok(m.goalStatus({ ...goal, paused: true, completed: true }) === 'completed', '完成优先于暂停')
})
