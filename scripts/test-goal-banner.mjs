import './lib/test-isolate.mjs'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const m = await importTestBundle({
    stdin: {
      contents: `
        export * from './src/shared/goal-banner'
        export { useGoalBanner } from './src/renderer/src/features/session/goal-banner-store'
        export { composerSubmitIdentity, sameComposerView } from './src/renderer/src/state/composer-recovery'
      `,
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

  const runner = { id: 'r1', runId: 'r1', generation: 1 }
  const blank = { activeRunnerId: 'r1', runners: [runner], session: null }
  const goals = m.useGoalBanner
  goals.getState().setGoal({ sessionId: null, title: '重写登录页', pendingFor: m.composerSubmitIdentity(blank) })
  const mine = (view) => m.sameComposerView(view, goals.getState().pendingFor)
  ok(mine(blank) && mine({ ...blank, runners: [{ ...runner, sessionId: 'new' }], session: { sessionId: 'new' } }), '待生效目标跟着空会话，拿到会话 id 后仍认得')
  ok(!mine({ ...blank, peekedSessionId: 'old', peekedPath: '/old.jsonl' }) && !mine({ ...blank, session: { sessionId: 'old', sessionFile: '/old.jsonl' } }), '打开旧会话时不显示也不绑定')
  goals.getState().movePending(m.composerSubmitIdentity(blank), { draftKey: 'wt', sessionId: 'wt' })
  ok(mine({ ...blank, session: { sessionId: 'wt' } }) && !mine(blank), '首条消息改在新工作树会话发出时，目标跟过去')
})
