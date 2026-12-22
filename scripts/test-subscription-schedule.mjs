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
await tick(at(3))
assert.equal(calls.length, 3)
for (const invalid of [{ time: '24:00' }, { model: 'other/model' }, { enabled: 'true' }]) {
  assert.equal(subscriptionSchedule({ anthropic: { ...rows.anthropic, ...invalid } }).anthropic.enabled, false)
}
console.log('✓ 默认关闭、订阅模型、并发与重启去重、错过不补发、跨天、独立时间、未登录与无效配置')
