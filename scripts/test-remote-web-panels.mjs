import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

// 弹层定位、常用模型和按钮短名两端各写一份，安卓端 CoreTest 用同一组数
await runSuite(import.meta.url, async (ok) => {
  const m = await importTestBundle({
    stdin: {
      contents: `
        export { popAt } from './src/web-remote/src/api/pop-at'
        export { levelRows, quickModels, shortName } from './src/web-remote/src/api/model-panel'
        export { resetText } from './src/web-remote/src/api/reset-text'
        export { lastDoneTurn } from './src/web-remote/src/components/message-turns'
      `,
      resolveDir: process.cwd(), loader: 'ts'
    },
    alias: { '@shared': './src/shared' }
  })

  const view = { width: 800, height: 700 }
  const spot = (left, top, size = 40) => ({ left, top, right: left + size, bottom: top + size })
  assert.deepEqual(m.popAt(spot(740, 10), view, { width: 232, height: 300 }), { left: 548, top: 54 })
  ok(true, '靠右的按钮：右边对齐，放在下面')
  assert.deepEqual(m.popAt(spot(20, 100), view, { width: 232, height: 300 }), { left: 20, top: 144 })
  ok(true, '靠左的按钮：左边对齐')
  assert.deepEqual(m.popAt(spot(600, 640), view, { width: 340, height: 500 }), { left: 300, top: 136 })
  ok(true, '下面放不下就放到上面')
  assert.deepEqual(m.popAt(spot(0, 300), view, { width: 232, height: 690 }), { left: 12, top: 12 })
  ok(true, '两头都放不下时夹在屏幕里，留 12 的边')

  ok(m.shortName('GPT-6.3 Astra') === 'Astra' && m.shortName('Claude Opus 5.6') === 'Opus 5.6', '短名去掉厂牌')
  ok(m.shortName('Grok 5') === 'Grok 5' && m.shortName('o9-mini') === 'o9-mini', '只剩版本号或本来就一个词时用全名')

  const model = (provider, id) => ({ provider, id, name: id })
  const all = [model('a', '1'), model('a', '2'), model('b', '3'), model('b', '4'), model('c', '5')]
  const ids = (list) => list.map((x) => x.id).join()
  ok(ids(m.quickModels(all, [{ provider: 'c', id: '5' }], all[3])) === '4,5,3,1', '在用的排第一，然后收藏、同一家、其余')
  ok(ids(m.quickModels(all, [], null, 2)) === '1,2', '没有当前模型时按原顺序')
  ok(ids(m.quickModels(all, [], model('z', '9'), 2)) === '9,1', '列表里没有的当前模型也要显示')
  ok(JSON.stringify([m.levelRows([1, 2, 3, 4, 5]), m.levelRows([1, 2, 3, 4, 5, 6, 7])]) === '[[[1,2,3,4,5]],[[1,2,3,4],[5,6,7]]]', '超过 5 档分两行')

  const now = new Date(2026, 11, 30, 12, 0).getTime()
  ok(m.resetText(new Date(2026, 11, 30, 23, 5).getTime(), now) === '23:05', '今天重置只说钟点')
  ok(m.resetText(new Date(2027, 0, 2, 9, 0).getTime(), now) === '周六 09:00', '几天内说周几')
  ok(m.resetText(new Date(2027, 0, 20, 9, 0).getTime(), now) === '1月20日', '更远说日期')

  const turn = (...roles) => roles.map((role, i) => ({ id: String(i), role }))
  ok(m.lastDoneTurn(turn('user', 'assistant', 'user', 'assistant', 'assistant'), true) === 1, '正在跑的那一轮不挂改动卡片')
  ok(m.lastDoneTurn(turn('user', 'assistant', 'user', 'assistant'), false) === 3 && m.lastDoneTurn(turn('user', 'assistant'), true) === -1, '做完挂在最后一条，第一轮还在跑时没有')
})
