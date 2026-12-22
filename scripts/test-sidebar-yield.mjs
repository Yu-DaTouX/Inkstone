import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { stepSidebarYield, panelNeedsSidebarRoom } = await compile('src/renderer/src/app/sidebar-yield.ts')
  const room = (windowWidth, extra = {}) => panelNeedsSidebarRoom({ panelOpen: true, compact: false, windowWidth, sidebarWidth: 288, inlineMin: 780, ...extra })
  ok(room(1000) === true, '1000 宽、侧栏 288 时打开右栏需要让出侧栏')
  ok(room(1200) === false, '够宽时不动侧栏')
  ok(room(700) === false, '收起侧栏也放不下时不收，交给浮层')
  ok(room(1000, { panelOpen: false }) === false, '右栏没开不需要')
  ok(room(1000, { compact: true }) === false, '窄窗口侧栏本来就是抽屉')

  let state = { needed: false, yielded: false }
  let step = stepSidebarYield(state, true, true)
  ok(step.open === false && step.state.yielded, '需要空间且侧栏开着：先收起侧栏')
  state = step.state
  step = stepSidebarYield(state, true, false)
  ok(step.open === undefined && step.state.yielded, '收起后保持记录')
  state = step.state
  step = stepSidebarYield(state, false, false)
  ok(step.open === true && !step.state.yielded, '右栏关掉后恢复侧栏')

  state = stepSidebarYield({ needed: false, yielded: false }, true, true).state
  state = stepSidebarYield(state, true, true).state
  ok(!state.yielded, '用户自己又打开侧栏后不再管它')
  step = stepSidebarYield(state, false, true)
  ok(step.open === undefined, '之后关右栏也不动侧栏')

  step = stepSidebarYield({ needed: false, yielded: false }, true, false)
  ok(step.open === undefined && !step.state.yielded, '侧栏本来就收着：不记账，关右栏时也不打开')
  state = stepSidebarYield({ needed: false, yielded: false }, true, true).state
  step = stepSidebarYield(state, false, false, true)
  ok(step.open === undefined && !step.state.yielded, '窗口缩成抽屉模式时不弹出抽屉')
})
