import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { importTestBundle } from './lib/test-bundle.mjs'

const { dailyRequests } = await importTestBundle({ entryPoints: ['src/main/subscription-schedule.ts'] })
const { subscriptionSchedule } = await importTestBundle({ entryPoints: ['src/shared/subscription-schedule.ts'] })
const rows = subscriptionSchedule()
const calls = []
let loggedIn = true
const host = {
  dir: await mkdtemp(join(tmpdir(), 'daily-requests-')),
  load: async () => rows,
  signedIn: async () => loggedIn,
  send: async (model) => calls.push(model)
}
const { tick } = dailyRequests(host)
const at = (day, minute = 0) => new Date(2026, 11, day, 8, minute)
await tick(at(1))
assert.deepEqual(calls, [])
rows['openai-codex'].enabled = rows.anthropic.enabled = true
await Promise.all([tick(at(1)), tick(at(1))])
await dailyRequests(host).tick(at(1))
assert.deepEqual(calls.sort(), ['anthropic/claude-haiku-5-5', 'openai-codex/gpt-6-luna'])
rows.anthropic.time = '08:30'
rows.anthropic.model = 'custom-model'
await tick(at(1, 30))
await tick(at(2, 1))
assert.equal(calls.length, 2)
await tick(at(2, 30))
assert.equal(calls[2], 'anthropic/custom-model')
loggedIn = false
assert.equal(rows.anthropic.autoRenew, false)
assert.equal(rows.anthropic.notifyReset, false)
await tick(at(3))
assert.equal(calls.length, 3)
for (const invalid of [{ time: '24:00' }, { model: 'other/model' }, { enabled: 'true' }]) {
  assert.equal(subscriptionSchedule({ anthropic: { ...rows.anthropic, ...invalid } }).anthropic.enabled, false)
}
loggedIn = true
const notices = []
const five = 5 * 3600_000
const start = at(4).getTime()
const quota = { durationMs: five, used: 83, total: 100, resetAt: start }
const week = { durationMs: 7 * 86400_000, used: 20, total: 100 }
host.windows = async () => [week, quota]
host.notify = provider => notices.push(provider)
const gpt = rows['openai-codex']
gpt.enabled = rows.anthropic.enabled = false
gpt.autoRenew = gpt.notifyReset = true
const poll = ms => tick(new Date(start + ms))
await poll(-60_000)
await poll(0)
assert.equal(calls.length, 3)
assert.deepEqual(notices, [])
quota.used = 0
quota.resetAt += five
await Promise.all([poll(60_000), poll(60_000)])
await dailyRequests(host).tick(new Date(start + 60_000))
assert.deepEqual(notices, ['openai-codex'])
assert.equal(calls.length, 4)
assert.equal(calls.at(-1), 'openai-codex/gpt-6-luna')
quota.resetAt += five
quota.used = 2
await poll(five)
assert.equal(notices.length, 2)
assert.equal(calls.length, 4)
week.used = 100
quota.used = 0
quota.resetAt += five
await poll(2 * five)
assert.equal(notices.length, 3)
assert.equal(calls.length, 4)
week.used = 15
gpt.notifyReset = false
gpt.time = '23:00'
gpt.enabled = true
quota.resetAt = undefined
await poll(3 * five)
await poll(3 * five)
assert.equal(notices.length, 3)
assert.equal(calls.length, 5)
gpt.enabled = gpt.autoRenew = false
rows.anthropic.notifyReset = true
quota.resetAt = start + 4 * five
await poll(4 * five - 60_000)
quota.resetAt = undefined
await poll(4 * five)
assert.equal(notices.at(-1), 'anthropic')
assert.equal(calls.length, 5)
assert.equal(subscriptionSchedule({ anthropic: { autoRenew: true, model: 'other/model' } }).anthropic.autoRenew, false)
rows.anthropic.notifyReset = false
rows.anthropic.autoRenew = true
quota.resetAt = start + 5 * five
await poll(5 * five - 60_000)
host.windows = async () => { throw new Error('offline') }
await poll(5 * five)
assert.equal(calls.length, 5)
host.windows = async () => [week, quota]
quota.resetAt += five
await poll(5 * five + 60_000)
assert.equal(calls.at(-1), 'anthropic/custom-model')
assert.equal(calls.length, 6)
assert.equal(notices.length, 4)
quota.resetAt += five
await poll(6 * five + 10 * 60_000)
assert.equal(calls.length, 6, '长时间休眠后不补发')
console.log('✓ 每日请求、登录与配置校验、真实窗口边界、并发和重启去重、续窗与每日撞期、周限额、已有用量、独立通知')
