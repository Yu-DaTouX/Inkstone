import { runSuite } from './lib/test-suite.mjs'
import { parseHTML } from 'linkedom'

await runSuite(import.meta.url, async (ok, compile) => {
  const { hasVisibleBlocker, isAnchorVisible } = await compile('src/renderer/src/features/feedback/coach-blocker.ts')
  const sized = (el) => (el.dataset.size === '0' ? { width: 0, height: 0 } : { width: 400, height: 300 })
  const page = (body) => parseHTML(`<html><body>${body}</body></html>`).document

  ok(!hasVisibleBlocker(page('<main>聊天</main>'), sized), '没有对话框：不挡')
  ok(hasVisibleBlocker(page('<div role="dialog">设置</div>'), sized), '打开着的对话框：挡')
  ok(hasVisibleBlocker(page('<div role="alertdialog">确认</div>'), sized), '确认框：挡')
  ok(!hasVisibleBlocker(page('<div hidden><div role="dialog">右栏</div></div>'), sized), '保持挂载、关闭后藏起的右栏 Sheet：不挡')
  ok(!hasVisibleBlocker(page('<div role="dialog" aria-hidden="true">右栏</div>'), sized), 'aria-hidden 的对话框：不挡')
  ok(!hasVisibleBlocker(page('<div inert><div role="dialog">右栏</div></div>'), sized), 'inert 里的对话框：不挡')
  ok(!hasVisibleBlocker(page('<div role="dialog" data-closed="">右栏</div>'), sized), '已关闭（data-closed）的对话框：不挡')
  ok(!hasVisibleBlocker(page('<div role="dialog" data-size="0">右栏</div>'), sized), '0×0 的对话框：不挡')
  ok(hasVisibleBlocker(page('<div hidden><div role="dialog">右栏</div></div><div role="dialog">设置</div>'), sized), '藏起的右栏 + 打开的设置：仍然挡')

  // 品牌按钮在侧栏里；非抽屉侧栏收起时仍挂载：负外边距移出屏幕 + visibility:hidden + inert
  const viewport = { width: 1100, height: 900 }
  const brandIn = (sideAttrs) => page(`<aside class="v3-side" ${sideAttrs}><button data-testid="t3-sidebar-brand">Inkstone</button></aside>`).querySelector('button')
  const shown = { left: 16, top: 12, right: 136, bottom: 40, width: 120, height: 28 }
  const offscreen = { left: -272, top: 12, right: -152, bottom: 40, width: 120, height: 28 }
  const anchor = (sideAttrs, rect, hidden) => isAnchorVisible(brandIn(sideAttrs), { viewport, rectOf: () => rect, hiddenOf: () => hidden })
  ok(anchor('', shown, false), '侧栏展开：品牌可作锚点')
  ok(!anchor('inert', offscreen, true), '手动收起侧栏：锚点不可见，不显示引导')
  ok(!anchor('', offscreen, true), '自动让位、收起动画进行中（还没 inert）：visibility 或移出屏幕都算不可见')
  ok(!anchor('', offscreen, false), '只是移出视口（矩形非零）：不可见')
  ok(anchor('', shown, false) && !anchor('aria-hidden="true"', shown, false), '重新展开后恢复；aria-hidden 祖先仍不算')
  ok(!isAnchorVisible(null, { viewport }), '找不到品牌按钮：不可见')
})
