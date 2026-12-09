import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { runProviderModelAutoSync, autoSyncCandidates, noteProviderSynced, AUTO_SYNC_INTERVAL_MS } = await compile('src/main/provider-model-sync.ts')
  const day = AUTO_SYNC_INTERVAL_MS
  const now = 10 * day
  const isLocal = (url) => /127\.0\.0\.1|localhost/.test(url)
  const view = (id, extra = {}) => ({ id, api: 'openai-completions', baseUrl: `https://${id}.example.com/v1`, models: [{ id: 'm' }], hasApiKey: true, ...extra })
  const list = [
    view('yan-fresh'),
    view('yan-stale'),
    view('yan-never'),
    view('yan-nokey', { hasApiKey: false }),
    view('yan-local', { baseUrl: 'http://127.0.0.1:8080/v1' })
  ]
  const stamps = { 'yan-fresh': now - day / 2, 'yan-stale': now - day - 1, 'yan-gone': now - day * 5 }

  ok(
    JSON.stringify(autoSyncCandidates(list, stamps, now, isLocal)) === '["yan-stale","yan-never"]',
    '24 小时内同步过、没 Key、本地端点都跳过'
  )
  ok(autoSyncCandidates([view('yan-x')], { 'yan-x': now + day }, now, isLocal).length === 1, '时间戳在未来（系统时钟回拨）时照常同步')

  const calls = []
  let written = null
  const outcome = await runProviderModelAutoSync({
    list: async () => list,
    sync: async (id) => {
      calls.push(id)
      if (id === 'yan-stale') return { ok: true, added: ['new-1', 'new-2'], message: '' }
      throw new Error('offline')
    },
    readStamps: async () => ({ ...stamps }),
    writeStamps: async (next) => { written = next },
    isLocal,
    now: () => now
  })
  ok(JSON.stringify(calls) === '["yan-stale","yan-never"]', '只对到期的服务发请求，且逐个进行')
  ok(outcome.added.length === 1 && outcome.added[0].provider === 'yan-stale' && outcome.added[0].models.length === 2, '汇总新增模型')
  ok(written?.['yan-never'] === now, '同步失败也记下时间，避免每次启动都重试')
  ok(written?.['yan-fresh'] === stamps['yan-fresh'], '未到期的时间戳保持不变')
  ok(!('yan-gone' in written), '已删除服务的时间戳被清掉')

  let wroteAgain = false
  const idle = await runProviderModelAutoSync({
    list: async () => [view('yan-fresh')],
    sync: async () => { throw new Error('should not call') },
    readStamps: async () => ({ 'yan-fresh': now - 1 }),
    writeStamps: async () => { wroteAgain = true },
    isLocal,
    now: () => now
  })
  ok(idle.checked.length === 0 && !wroteAgain, '没有到期服务时不发请求也不写文件')

  const broken = await runProviderModelAutoSync({
    list: async () => [view('yan-a')],
    sync: async () => ({ ok: true, added: [], message: '' }),
    readStamps: async () => { throw new Error('corrupt') },
    writeStamps: async () => {},
    isLocal,
    now: () => now
  })
  ok(broken.checked.length === 1 && broken.added.length === 0, '时间戳文件损坏时按从未同步处理')

  let manual = null
  await noteProviderSynced('yan-a', { readStamps: async () => ({ 'yan-b': 1 }), writeStamps: async (next) => { manual = next }, now: () => now })
  ok(manual?.['yan-a'] === now && manual?.['yan-b'] === 1, '手动刷新成功后也重置 24 小时计时')
})
