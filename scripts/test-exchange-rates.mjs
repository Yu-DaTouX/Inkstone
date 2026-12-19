import './lib/test-isolate.mjs'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { createRatesService, RATES_SOURCE_URL } = await compile('src/main/exchange-rates.ts')
  const file = join(process.env.YAN_DATA_DIR, 'rates-test.json')
  let clock = Date.parse('2026-12-19T00:00:00Z')
  const calls = []
  let reply = { ok: true, body: { amount: 1, base: 'USD', date: '2026-12-18', rates: { CNY: 7.2, EUR: 0.95, JPY: 151, HKD: 7.8, GBP: 0.8 } } }
  const fetch = async (url) => {
    calls.push(url)
    if (reply instanceof Error) throw reply
    return { ok: reply.ok, json: async () => reply.body }
  }
  const service = createRatesService({ file, fetch, now: () => clock })
  const first = await service.get()
  ok(first?.date === '2026-12-18' && first.rates.CNY === 7.2 && calls.length === 1 && calls[0] === RATES_SOURCE_URL, '第一次取到并返回汇率')
  ok(existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).rates.CNY === 7.2, '取到的汇率落盘，下次启动直接用')
  await service.get()
  ok(calls.length === 1, '12 小时内不重复联网')

  clock += 13 * 3600_000
  reply = { ok: true, body: { base: 'USD', date: '2026-12-19', rates: { CNY: 7.3 } } }
  const stale = await service.get()
  ok(stale.rates.CNY === 7.2 && calls.length === 2, '过期时先返回旧汇率，后台刷新')
  await new Promise((r) => setTimeout(r, 0))
  ok((await service.get()).rates.CNY === 7.3, '刷新完成后用新汇率')

  const reopened = createRatesService({ file, fetch, now: () => clock })
  ok((await reopened.get()).rates.CNY === 7.3 && calls.length === 2, '重启后读本地缓存，不立刻联网')

  const failing = createRatesService({ file: join(process.env.YAN_DATA_DIR, 'none.json'), fetch, now: () => clock })
  reply = new Error('offline')
  ok(await failing.get() === null && calls.length === 3, '取不到时返回空，界面用内置汇率')
  await failing.get()
  ok(calls.length === 3, '失败后 30 分钟内不再重试')
  clock += 31 * 60_000
  reply = { ok: false, body: {} }
  ok(await failing.get() === null && calls.length === 4, '过了重试间隔再试一次；非 2xx 也当失败')
  reply = { ok: true, body: { base: 'EUR', date: '2026-12-19', rates: { CNY: 8 } } }
  clock += 31 * 60_000
  ok(await failing.get() === null, '内容不对的回复不用')
})
