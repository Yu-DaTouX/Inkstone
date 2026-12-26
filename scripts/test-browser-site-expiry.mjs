import { runSuite } from './lib/test-suite.mjs'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  const main = await readFile('src/main/index.ts', 'utf8')
  const dialog = await readFile('src/renderer/src/features/browser/SiteAskDialog.tsx', 'utf8')
  const { ask, expire, active, answer } = await compileInline(`
    let seq = 0, asks = [], deliver
    const timers = new Map(), win = { isDestroyed: () => false }
    const randomUUID = () => String(++seq)
    const setTimeout = (fn, ms) => { timers.set(seq, {fn, ms}); return seq }
    const clearTimeout = id => timers.delete(id)
    const subscribePush = (ch, callback) => { deliver = msg => { if (msg.ch === ch) callback(msg) } }
    const useEffect = fn => fn(), setAsks = fn => { asks = fn(asks) }, push = msg => deliver(msg)
    ${dialog.slice(dialog.indexOf('  useEffect('), dialog.indexOf('  useEffect(() => {'))}
    ${main.slice(main.indexOf('const browserSiteAsks ='), main.indexOf('\n}', main.indexOf('function answerBrowserSiteApproval')) + 2)}
    export const active = () => asks[0]?.id ?? null
    export const expire = id => { const timer = timers.get(id); if (timer?.ms === 120000) timer.fn() }
    export { askBrowserSiteApproval as ask, answerBrowserSiteApproval as answer }
  `)
  const a = ask('a', 'a'), b = ask('b', 'b')
  assert.equal(active(), '1')
  expire(1)
  answer('1', true)
  assert.equal(await a, false)
  assert.equal(active(), '2', '过期请求消失，后续站点不被遮挡')
  expire(2)
  assert.equal(await b, false)
  ok(active() === null, '最后一条过期后无活动弹窗')
})
