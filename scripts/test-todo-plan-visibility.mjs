import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { planCardVisible } = await compile('src/renderer/src/features/composer/plan-card-state.ts', { platform: 'neutral' })

  ok(planCardVisible(true, 1, 1), '本轮的清单保留')
  ok(!planCardVisible(true, 1, 2), '下一轮未更新清单时隐藏')
  ok(!planCardVisible(true, 1, 3), '后续回合仍不显示旧清单')
  ok(planCardVisible(true, 2, 2), '下一轮有更新则重新显示')
  ok(!planCardVisible(false, 2, 2), '空清单不显示')
  ok(planCardVisible(true, null, 2), '不记录轮次的实时计划仍正常显示')
})
