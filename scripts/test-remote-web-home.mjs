import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { importTestBundle } from './lib/test-bundle.mjs'
import { readFile } from 'node:fs/promises'
import { runSuite } from './lib/test-suite.mjs'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

await runSuite(import.meta.url, async (ok, _compile, { withEnv }) => {
  const { homeGroups, agoText, sessionTime } = await importTestBundle({
    stdin: { contents: `export * from './src/web-remote/src/api/home-groups'`, resolveDir: process.cwd(), loader: 'ts' },
    alias: { '@shared': './src/shared' }
  })

  // 解除配对的确认框先关闭，等待电脑回应时仍可添加另一台电脑。
  const app = await readFile('src/web-remote/src/App.tsx', 'utf8')
  const handlers = app.match(/^  const handlePaired = [\s\S]*?^  const handleUnpair = [\s\S]*?^  \}/m)?.[0]
  assert.ok(handlers)
  const { actions, loadConnections, loadActiveConnectionId } = await importTestBundle({
    stdin: { resolveDir: process.cwd(), loader: 'ts', contents: `
      import { saveConnections, saveActiveConnectionId } from './src/web-remote/src/api/storage'
      export { loadConnections, loadActiveConnectionId } from './src/web-remote/src/api/storage'
      export function actions({ connections, client, activeClient, setConnections, setActiveId }) {
        const connection = client.connection
        const pairing = { current: { connections, activeId: connection.id } }
        const noop = () => {}, desktopBridge = () => null, isNativeApp = () => false
        const disableWebPush = async () => {}, RelayTunnel = { for: () => ({ close: noop }) }
        const setPanelTab = noop, setActiveSessionId = noop, setAddingPair = noop, setComposing = noop
        const setSidebarOpen = noop, setPushPrompt = noop, setInitialPairing = noop
        ${handlers}
        return { handlePaired, handleUnpair }
      }` }, alias: { '@shared': './src/shared' }
  })
  const oldStorage = globalThis.localStorage
  const disk = new Map()
  globalThis.localStorage = { setItem: (k, v) => disk.set(k, v), getItem: k => disk.get(k), removeItem: k => disk.delete(k) }
  try {
    const [a, b, c] = ['A', 'B', 'C'].map(id => ({ id, relay: { hostKey: id } }))
    const revoke = Promise.withResolvers()
    const client = { connection: a, revokeSelf: () => revoke.promise, reading: { clear() {} }, outbox: { clear() {} } }
    const activeClient = { current: client }
    let list = [a, b]
    const { handleUnpair, handlePaired } = actions({ connections: list, client, activeClient,
      setConnections: next => { list = typeof next === 'function' ? next(list) : next },
      setActiveId: id => { activeClient.current = { connection: list.find(c => c.id === id) } } })
    const pending = handleUnpair()
    await Promise.resolve()
    handlePaired(c)
    ok(loadActiveConnectionId() === 'C' && loadConnections()[0].id === 'C', '新配对的 C 已保存并选中')
    revoke.resolve()
    await pending
    const ids = loadConnections().map(c => c.id)
    ok(ids.includes('C') && ids.includes('B') && !ids.includes('A') && loadActiveConnectionId() === 'C',
      '迟到的解除 A 只能删除 A，不能抹掉新配对的 C 或改选 B', JSON.stringify([ids, loadActiveConnectionId()]))
  } finally {
    if (oldStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = oldStorage
  }

  await withEnv({ TZ: 'Australia/Sydney' }, async () => {
    const at = (text) => new Date(text).getTime()
    assert.equal(at('2026-12-26T12:00'), Date.UTC(2026, 11, 26, 1), '测试时区没有生效')

    const now = at('2026-12-26T12:00')
    const session = (id, time, extra = {}) => ({ id, title: id, updatedAt: typeof time === 'string' ? at(time) : time, projectId: 'a', ...extra })
    const names = { a: '砚', b: '官网' }
    const nameOf = (s) => names[s.projectId] ?? s.cwdName ?? ''
    const group = (list, { byProject = false, marks = {}, when = now } = {}) => homeGroups(list, byProject, nameOf, (s) => marks[s.id] ?? null, when)
    const shape = (groups) => groups.map((g) => [g.title, g.items.map((s) => s.id).join()])

    {
      const list = [
        session('更早', now - 30 * DAY), session('昨天', now - DAY), session('六天前', now - 6 * DAY), session('今天', now - HOUR),
        session('未读', now - 9 * DAY), session('在跑', now - 8 * DAY), session('置顶', now - 40 * DAY, { pinned: true }),
        session('等我旧', now - 60 * DAY, { pinned: true }), session('等我新', now - 50 * DAY)
      ]
      const marks = { 等我旧: 'ask', 等我新: 'ask', 在跑: 'running', 未读: 'unread' }
      const out = group(list, { marks })
      assert.deepEqual(shape(out), [
        ['等你处理', '等我新,等我旧'], ['已置顶', '置顶'], ['运行中', '在跑'], ['未读', '未读'],
        ['今天', '今天'], ['昨天', '昨天'], ['最近 7 天', '六天前'], ['更早', '更早']
      ])
      ok(true, '按状态：等你处理 → 已置顶 → 运行中 → 未读 → 日期，和活动时间无关')
      ok(!out.find((g) => g.key === 'pinned').items.some((s) => marks[s.id] === 'ask'), '置顶的会话在等你处理时不在置顶组重复出现')
      ok(out.every((g) => !g.project), '状态组和日期组不能折叠')

      const both = group([session('甲', now, { pinned: true }), session('乙', now - MIN, { pinned: true })], { marks: { 甲: 'running', 乙: 'unread' } })
      assert.deepEqual(shape(both), [['已置顶', '甲,乙']])
      ok(true, '置顶的会话在运行或未读时仍留在置顶组')

      for (const byProject of [false, true]) {
        const ids = group(list, { byProject, marks }).flatMap((g) => g.items.map((s) => s.id))
        assert.deepEqual(ids.toSorted(), list.map((s) => s.id).toSorted())
      }
      ok(true, '两种排法下每个会话都恰好出现一次')
      ok(group([]).length === 0, '没有会话就没有分组')
    }

    {
      const list = [
        session('a旧', now - 9 * DAY), session('散一', now - 3 * DAY, { projectId: undefined, cwdName: '下载' }),
        session('b', now - DAY, { projectId: 'b' }), session('散二', now - 2 * DAY, { projectId: undefined, cwdName: '桌面' }),
        session('散三', now - 5 * DAY, { projectId: undefined, cwdName: '下载' }), session('无名', now - 7 * DAY, { projectId: undefined }),
        session('a新', now), session('置顶', now - 20 * DAY, { projectId: 'b', pinned: true }), session('等我', now - 30 * DAY)
      ]
      const out = group(list, { byProject: true, marks: { 等我: 'ask', a旧: 'running', b: 'unread' } })
      assert.deepEqual(shape(out), [
        ['等你处理', '等我'], ['已置顶', '置顶'], ['砚', 'a新,a旧'], ['官网', 'b'], ['桌面', '散二'], ['下载', '散一,散三'], ['其他', '无名']
      ])
      ok(true, '按项目：同项目聚在一组，组按最近活动排；没有项目的按 cwdName 分，都没有的归其他')
      assert.deepEqual(out.map((g) => g.project), [undefined, undefined, { id: 'a' }, { id: 'b' }, { id: undefined }, { id: undefined }, { id: undefined }])
      ok(new Set(out.map((g) => g.key)).size === out.length, '项目组带项目 id，散会话没有；分组键不重复')

      const clash = group([session('项目', now, { projectId: 'x' }), session('文件夹', now - MIN, { projectId: undefined, cwdName: 'x' })], { byProject: true })
      ok(clash.length === 2, '文件夹名恰好等于项目 id 时不会并成一组')
    }

    {
      const list = [
        session('有活动', now - 9 * DAY, { lastActivityAt: now - MIN }), session('只有更新', now - HOUR),
        session('零', now - 2 * HOUR, { lastActivityAt: 0 })
      ]
      assert.deepEqual(shape(group(list)), [['今天', '有活动,只有更新,零']])
      ok(sessionTime(list[2]) === now - 2 * HOUR, '优先用最近活动时间，缺失或为 0 时退回更新时间')
      const same = ['甲', '乙', '丙'].map((id) => session(id, now))
      ok(shape(group(same))[0][1] === '甲,乙,丙', '时间相同保持原来的先后')
    }

    {
      const list = Object.freeze([session('旧', now - DAY), session('新', now), session('等我', now - 2 * DAY)].map(Object.freeze))
      const before = structuredClone(list)
      group(list, { marks: { 等我: 'ask' } })
      group(list, { byProject: true })
      assert.deepEqual(list, before)
      ok(true, '传入的数组和会话不被改动')
    }

    const day = (time, when) => group([session('x', time)], { when: at(when) })[0].title
    {
      const table = [
        ['2026-12-26T00:00', '今天'], ['2026-12-25T23:59:59.999', '昨天'], ['2026-12-25T00:00', '昨天'], ['2026-12-24T23:59:59.999', '最近 7 天'],
        ['2026-12-20T00:00', '最近 7 天'], ['2026-12-19T23:59:59.999', '更早'], ['2026-12-27T09:00', '今天']
      ]
      for (const clock of ['2026-12-26T00:00', '2026-12-26T12:00', '2026-12-26T23:59:59.999']) {
        for (const [time, title] of table) assert.equal(day(time, clock), title, `${clock} 看 ${time}`)
      }
      ok(true, '日期按当地午夜分：今天、昨天、最近 7 天（到第 6 天）、更早；电脑时钟偏快的算今天')
      ok(day('2026-12-25T23:59', '2026-12-26T00:01') === '昨天' && day('2026-12-25T23:59', '2026-12-25T23:59:30') === '今天', '跨过午夜，两分钟前的也算昨天')
    }
    {
      const offset = (text) => new Date(text).getTimezoneOffset()
      assert.ok(offset('2026-10-04T00:00') !== offset('2026-10-05T00:00') && offset('2026-04-05T00:00') !== offset('2026-04-06T00:00'), '选的日子不是夏令时切换日')
      const table = [
        // 10 月 4 日只有 23 小时
        ['2026-10-04T00:00', '2026-10-04T23:59', '今天'], ['2026-10-04T00:00', '2026-10-05T00:00', '昨天'], ['2026-10-03T23:59', '2026-10-05T00:00', '最近 7 天'],
        ['2026-09-29T00:00', '2026-10-05T00:00', '最近 7 天'], ['2026-09-28T23:59', '2026-10-05T00:00', '更早'],
        // 4 月 5 日有 25 小时
        ['2026-04-05T00:00', '2026-04-05T23:59', '今天'], ['2026-04-05T00:00', '2026-04-06T00:00', '昨天'], ['2026-04-04T23:59', '2026-04-06T00:00', '最近 7 天'],
        ['2026-03-31T00:00', '2026-04-06T00:00', '最近 7 天'], ['2026-03-30T23:59', '2026-04-06T00:00', '更早']
      ]
      for (const [time, clock, title] of table) assert.equal(day(time, clock), title, `${clock} 看 ${time}`)
      ok(true, '夏令时切换那天只有 23 或 25 小时，分界仍在当地午夜')
    }

    {
      const table = [
        [0, '刚刚'], [MIN - 1, '刚刚'], [MIN, '1 分钟'], [HOUR - 1, '59 分钟'], [HOUR, '1 小时'], [DAY - 1, '23 小时'],
        [DAY, '1 天'], [30 * DAY - 1, '29 天'], [30 * DAY, '1 个月'], [75 * DAY, '2 个月'], [-5 * MIN, '刚刚']
      ]
      for (const [past, text] of table) assert.equal(agoText(now - past, now), text, `${past} 毫秒前`)
      ok(agoText(0, now) === '', '多久以前：各档分界、未来时间算刚刚、满 30 天按月、没有时间留空')
    }
  })
})
