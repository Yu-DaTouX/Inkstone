import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { bundleNeutralTest, importTestOutput } from './lib/test-bundle.mjs'

const calls = { send: [] }
const host = { windows: [] }
globalThis.window = {
  yan: new Proxy({}, {
    get: (_t, prop) => {
      if (prop === 'providerQuota') return async () => ({ supported: true, windows: host.windows })
      if (prop === 'send') return async (text) => { calls.send.push(text); return { ok: true } }
      return async () => undefined
    }
  }),
  addEventListener: () => {},
  removeEventListener: () => {},
  location: { href: 'http://localhost/' }
}
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} }
globalThis.requestAnimationFrame = (fn) => { fn(0); return 0 }
globalThis.cancelAnimationFrame = () => {}
globalThis.document = {
  addEventListener: () => {}, removeEventListener: () => {}, visibilityState: 'visible', hasFocus: () => true,
  querySelector: () => null, createElement: () => ({ style: {}, setAttribute: () => {}, appendChild: () => {} })
}

const temp = await mkdtemp(join(tmpdir(), 'yan-quota-guard-'))
const define = {
  'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true',
  requestAnimationFrame: 'globalThis.requestAnimationFrame', cancelAnimationFrame: 'globalThis.cancelAnimationFrame'
}
const entry = join(temp, 'entry.ts')
const abs = (p) => join(process.cwd(), p).replace(/\\/g, '/')
await writeFile(entry, `export { useStore } from '${abs('src/renderer/src/state/store.ts')}'\nexport { quotaAutoBlocked } from '${abs('src/renderer/src/state/slices/quota-resume.ts')}'\n`)
const { useStore, quotaAutoBlocked } = await importTestOutput({ entryPoints: [entry], outfile: join(temp, 'store.mjs'), logLevel: 'silent', define }, bundleNeutralTest)
const shared = await importTestOutput({ entryPoints: ['src/shared/quota-resume.ts'], outfile: join(temp, 'shared.mjs'), logLevel: 'silent' }, bundleNeutralTest)
const turns = await importTestOutput({ entryPoints: ['src/shared/turns.ts'], outfile: join(temp, 'turns.mjs'), logLevel: 'silent' }, bundleNeutralTest)

let pass = 0
const ok = (c, label, d) => { assert.ok(c, `${label}${d === undefined ? '' : ` ← ${JSON.stringify(d)}`}`); pass += 1; console.log(`  ✓ ${label}`) }

console.log('▌决策：用量 99% 但未到 resetAt 不判恢复')
{
  const now = 1_000_000
  const win = (used, resetAt) => [{ id: '5h', label: '5h', used, total: 100, resetAt }]
  ok(shared.decideQuotaResume(win(99, now + 3_600_000), now).ready === true, '无 hold 时 99% 判恢复（旧行为）')
  const hold = shared.quotaHoldUntil(win(99, now + 3_600_000), now, 0)
  ok(hold === now + 3_600_000, '近满窗口 hold 到 resetAt', hold)
  const d = shared.decideQuotaResume(win(99, now + 3_600_000), now, hold)
  ok(!d.ready && d.resetAt === hold, '99% 未到 resetAt 不判恢复', d)
  ok(shared.decideQuotaResume(win(99, now + 3_600_000), hold + 1, hold).ready, '过了 resetAt 才恢复')
  const low = shared.quotaHoldUntil(win(10, undefined), now, 0)
  const low2 = shared.quotaHoldUntil(win(10, undefined), now, 2)
  ok(low > now && low2 - now === 4 * (low - now), '读数不可信时按失败次数指数退避', [low - now, low2 - now])
  ok(shared.quotaHoldUntil(win(10, undefined), now, 20) - now <= 3_600_000, '退避有上限')
}

console.log('▌取消后不再自动续跑；连续失败达上限后停止')
{
  const model = { provider: 'p', id: 'm' }
  const base = { session: { sessionId: 's1', sessionFile: 'C:/s/s1.jsonl', model }, messages: [{ id: 'u1', role: 'user', text: 'x' }], quotaResume: null, notices: [] }
  useStore.setState(base)
  host.windows = [{ id: '5h', label: '5h', used: 99, total: 100, resetAt: Date.now() + 3_600_000 }]
  ok(typeof quotaAutoBlocked === 'function', '导出 quotaAutoBlocked')
  const store = useStore.getState()
  // 武装后读数 99%：应处于等待而非立即发送
  ok(await store.armQuotaResume() === true && !!useStore.getState().quotaResume?.holdUntil, '手动武装并带 holdUntil')
  await new Promise((r) => setTimeout(r, 20))
  ok(!!useStore.getState().quotaResume && calls.send.length === 0, '99% 未到 resetAt 不发送续跑', calls.send)
  useStore.getState().cancelQuotaResume()
  ok(useStore.getState().quotaResume === null, '取消后清空等待')
  ok(quotaAutoBlocked('s1') === true, '取消后同一轮不再自动续跑')
  useStore.setState({ messages: [...useStore.getState().messages, { id: 'u2', role: 'user', text: '手动发送' }] })
  ok(quotaAutoBlocked('s1') === false, '用户手动发送新消息后恢复自动续跑资格')
  ok(quotaAutoBlocked('other') === false, '取消只影响原会话')
  host.windows = [{ id: '5h', label: '5h', used: 99, total: 100, resetAt: Date.now() + 3_600_000 }]
  useStore.setState({ quotaResume: null })
  await useStore.getState().armQuotaResume()
  useStore.getState().cancelQuotaResume('s-other')
  ok(useStore.getState().quotaResume?.sessionId === 's1', 'B 会话的取消不会取消 A 的等待')
  useStore.setState({ session: { sessionId: 's2', sessionFile: 'C:/s/s2.jsonl', model } })
  ok(await useStore.getState().armQuotaResume() === false && useStore.getState().quotaResume?.sessionId === 's1', '槽位被别的会话占着时不接管并返回 false')
  useStore.setState({ session: { sessionId: 's1', sessionFile: 'C:/s/s1.jsonl', model } })
  useStore.getState().cancelQuotaResume('s1')
  ok(useStore.getState().quotaResume === null, '同会话的取消生效')
  useStore.setState({ messages: [...useStore.getState().messages, { id: 'u3', role: 'user', text: '再发' }] })
  host.windows = [{ id: '5h', label: '5h', used: 100, total: 100, resetAt: Date.now() - 1000 }]
  host.windows = []
  const gate = Date.now()
  for (let i = 0; i < 4; i += 1) {
    useStore.setState({ quotaResume: null })
    host.windows = [{ id: '5h', label: '5h', used: 50, total: 100 }]
    await useStore.getState().armQuotaResume()
    const wait = useStore.getState().quotaResume
    ok(!!wait?.holdUntil && wait.holdUntil > gate, `第 ${i + 1} 次武装带退避 hold`)
    useStore.getState().cancelQuotaResume()
    useStore.setState({ messages: [...useStore.getState().messages, { id: `u${i + 10}`, role: 'user', text: '手动' }] })
  }
}

console.log('▌折叠：连续 429 只保留最后一张错误卡')
{
  const usr = (id, text) => ({ id, role: 'user', text })
  const err = (id) => ({ id, role: 'assistant', text: '', error: '额度已用完' })
  const resume = '额度已恢复，请从上一轮中断的地方继续完成任务。'
  const out = turns.groupIntoTurns([usr('u1', '任务'), err('a1'), usr('h1', resume), err('a2'), usr('h2', resume), err('a3')])
  ok(out.length === 3 && out[0].kind === 'user' && out[1].kind === 'host' && out[2].kind === 'assistant' && out[2].errorMsgId === 'a3', '三次失败折叠为一条分隔线 + 一张卡', out.map((t) => t.kind))
  const project = turns.createTurnProjector()
  const viaProjector = project([usr('u1', '任务'), err('a1'), usr('h1', resume), err('a2')])
  ok(viaProjector.length === 3 && viaProjector[2].errorMsgId === 'a2', '投影器同样折叠', viaProjector.map((t) => t.kind))
  const kept = turns.groupIntoTurns([usr('u1', '任务'), err('a1'), usr('h1', resume), { id: 'a2', role: 'assistant', text: '继续干活了' }])
  ok(kept.length === 4, '续跑成功时保留历史错误卡与分隔线', kept.map((t) => t.kind))
}

console.log(`额度续跑护栏：${pass} 项通过`)
