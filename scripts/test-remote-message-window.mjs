import './lib/test-isolate.mjs'
import { join } from 'node:path'
import { importTestFile } from './lib/test-bundle.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  await withTestDir('yan-remote-window-', async (dir) => {
    const w = await importTestFile(join(process.cwd(), 'src/web-remote/src/components/message-window.ts'), join(dir, 'window.mjs'))
    const ids = (n, prefix = 'm') => Array.from({ length: n }, (_, i) => `${prefix}${i}`)

    const small = ids(120)
    ok(JSON.stringify(w.windowRange(small, null)) === JSON.stringify({ start: 0, end: 120 }), '不足上限时跟随模式全部挂载')
    const big = ids(900)
    const tail = w.windowRange(big, null)
    ok(tail.start === 900 - w.WINDOW_MAX && tail.end === 900, `跟随模式只挂最后 ${w.WINDOW_MAX} 条`)

    const earlier = w.earlierRange(tail)
    ok(earlier.start === tail.start - w.WINDOW_STEP && earlier.end - earlier.start === w.WINDOW_MAX, '向前一步：起点前移，挂载条数不超过上限')
    const pinned = w.windowOf(big, earlier)
    ok(pinned && pinned.fromId === big[earlier.start] && pinned.toId === big[earlier.end - 1], '离开尾部后用两端 id 固定窗口')
    const appended = [...big, 'n0', 'n1']
    const kept = w.windowRange(appended, pinned)
    ok(kept.start === earlier.start && kept.end === earlier.end, '流式追加时固定窗口不动')
    const prepended = [...ids(150, 'old'), ...big]
    const shifted = w.windowRange(prepended, pinned)
    ok(shifted.start === earlier.start + 150 && shifted.end === earlier.end + 150, '前面插入更早一页后窗口按 id 跟着平移')

    const later = w.laterRange(earlier, big.length)
    ok(later.end === Math.min(900, earlier.end + w.WINDOW_STEP) && later.end - later.start <= w.WINDOW_MAX, '向后一步：终点后移，挂载条数不超过上限')
    ok(w.windowOf(big, w.laterRange(later, big.length)) === null, '回到尾部且不超上限时恢复跟随')

    const loaded = [...ids(150, 'old'), ...ids(300)]
    const fromServer = w.windowOf(loaded, w.earlierRange({ start: 150, end: loaded.length }, 150))
    const shown = w.windowRange(loaded, fromServer)
    ok(shown.start === 0 && shown.end === w.WINDOW_MAX, '服务端翻来的一页挂进窗口，尾部按上限让出')
    ok(fromServer.toId === loaded[w.WINDOW_MAX - 1], '尾部被让出时记录窗口末条')

    ok(JSON.stringify(w.windowRange(ids(10, 'x'), pinned)) === JSON.stringify({ start: 0, end: 10 }), '找不到窗口起点（整份历史换了）时回到跟随')
    const lost = w.windowRange([...big.slice(0, 500)], { fromId: big[100], toId: 'gone' })
    ok(lost.start === 100 && lost.end === 100 + w.WINDOW_MAX, '找不到窗口末条时按上限截断')
    let start = 0
    let range = { start: 0, end: w.WINDOW_MAX }
    for (let step = 0; step < 20; step += 1) {
      range = w.laterRange(range, big.length)
      start = range.start
      if (range.end - range.start > w.WINDOW_MAX) break
    }
    ok(range.end === 900 && range.end - range.start <= w.WINDOW_MAX && start >= 0, '连续向后翻页始终不超过上限')
  })
})
