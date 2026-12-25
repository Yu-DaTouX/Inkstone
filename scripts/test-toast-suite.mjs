import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  // test-toast-layout
  {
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
  }
  // test-toast-text
  {
    const { toastHeadline, TOAST_TITLE_MAX } = await compile('src/shared/toast-text.ts')
    ok(toastHeadline('第一行标题\n第二行细节') === '第一行标题', '通知标题：只取第一行')
    ok(toastHeadline('  模型额度已到限，已停止自动重试。模型额度已用尽  ') === '模型额度已到限，已停止自动重试。', '通知标题：取第一句并去空白')
    ok(toastHeadline('') === '' && toastHeadline('   ') === '', '通知标题：空文本返回空')
    const long = 'x'.repeat(TOAST_TITLE_MAX + 20)
    const short = toastHeadline(long)
    ok(short.length === TOAST_TITLE_MAX && short.endsWith('…'), '通知标题：超长截断并加省略号', short)
    ok(toastHeadline('English error message. More detail follows') === 'English error message.', '通知标题：英文按句号断句')
  }
})
