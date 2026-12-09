import { readFile } from 'node:fs/promises'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { toastShiftDeltas, boxesOverlap, toastTextClipped } = await compile('src/renderer/src/ui/toast-layout.ts')

  const before = new Map([['a', 0], ['b', 78]])
  const after = new Map([['n', 0], ['a', 78], ['b', 156]])
  const deltas = toastShiftDeltas(before, after)
  ok(deltas.get('a') === -78 && deltas.get('b') === -78, '新提醒插到最上方：旧提醒从原位置下移', JSON.stringify([...deltas]))
  ok(!deltas.has('n'), '新提醒不参与位移过渡（走弹出动画）')
  const closed = toastShiftDeltas(new Map([['a', 0], ['b', 78]]), new Map([['b', 0]]))
  ok(closed.get('b') === 78 && closed.size === 1, '上方提醒收回后，下方提醒补位上移')
  ok(toastShiftDeltas(new Map([['a', 10]]), new Map([['a', 10.4]])).size === 0, '亚像素变化不触发动画')

  const region = { left: 600, top: 48, right: 960, bottom: 200 }
  ok(boxesOverlap(region, { left: 500, top: 40, right: 1000, bottom: 700 }), '提醒与原生浏览器视图重叠时判为遮挡')
  ok(!boxesOverlap(region, { left: 960, top: 40, right: 1400, bottom: 700 }), '提醒已让开面板（贴边不算重叠）')
  ok(!boxesOverlap(region, null) && !boxesOverlap(region, { left: 0, top: 0, right: 0, bottom: 0 }), '无浏览器视图或尺寸为零时不登记遮挡')

  ok(toastTextClipped([{ scrollHeight: 40, clientHeight: 20, scrollWidth: 100, clientWidth: 100 }]), '文字超出三行高度时判为截断')
  ok(!toastTextClipped([{ scrollHeight: 20, clientHeight: 20, scrollWidth: 100, clientWidth: 100 }, null]), '未超出时不显示详情')

  const css = await readFile('src/renderer/src/ui/ui.css', 'utf8')
  const region_css = css.slice(css.indexOf('.ui-toast-region {'), css.indexOf('  .ui-toast {'))
  ok(/top: calc\(var\(--size-head\)/.test(region_css) && !/bottom:/.test(region_css), '提醒区固定在窗口右上角（顶栏下方）')
  const toast_css = css.slice(css.indexOf('  .ui-toast {'), css.indexOf('  .ui-toast[data-leaving]'))
  ok(/height: calc\(var\(--toast-lines\)/.test(toast_css) && /--t-footnote-lh\) \* 2/.test(toast_css), '每条提醒固定为三行文字高度')
  ok(/display: flex;/.test(region_css) && /flex-direction: column;/.test(region_css) && !css.includes('.ui-toast-region ol {'), '多条提醒在 region 上纵向堆叠（RAC 的 ol/li 是内联 display: contents）')

  const toast = await readFile('src/renderer/src/ui/Toast.tsx', 'utf8')
  ok(/motionAllowed\(\) \? toastShiftDeltas/.test(toast), '下移位移过渡尊重减弱动效')
})
