import './lib/test-isolate.mjs'
import { build } from 'esbuild'
import { pathToFileURL } from 'node:url'
import { runSuite } from './lib/test-suite.mjs'

export async function runKeepAwakeTests(ok) {
  await build({ entryPoints: ['src/shared/keep-awake.ts'], outfile: 'out/test/keep-awake.mjs', bundle: true, format: 'esm', platform: 'neutral', logLevel: 'silent' })
  const { hasKeepAwakeWork, shouldKeepAwake, KEEP_AWAKE_RELEASE_MS } = await import(pathToFileURL('out/test/keep-awake.mjs').href)
  ok(shouldKeepAwake({ working: true, onBattery: false }) === true, '保持唤醒：在跑、插电、设置缺省 → 保持')
  ok(shouldKeepAwake({ working: false, onBattery: false }) === false, '保持唤醒：没在跑 → 不保持')
  ok(shouldKeepAwake({ working: true, onBattery: false, whileWorking: false }) === false, '保持唤醒：总开关关闭 → 不保持')
  ok(shouldKeepAwake({ working: true, onBattery: true }) === true, '保持唤醒：用电池且设置缺省 → 保持')
  ok(shouldKeepAwake({ working: true, onBattery: true, onBatteryAllowed: false }) === false, '保持唤醒：用电池且禁止 → 不保持')
  ok(shouldKeepAwake({ working: true, onBattery: false, onBatteryAllowed: false }) === true, '保持唤醒：禁止电池模式不影响插电')
  ok(shouldKeepAwake({ working: false, onBattery: false, always: true, whileWorking: false }) === true, '保持唤醒：常开时没任务也保持，不看运行时开关')
  ok(shouldKeepAwake({ working: false, onBattery: true, always: true, onBatteryAllowed: false }) === false, '保持唤醒：常开仍遵守禁止用电池')
  const idle = { sessions: [{ running: false }], runningSubagents: 0, quotaWaiting: false, timerWaiting: false }
  ok(hasKeepAwakeWork(idle) === false, '保持唤醒：会话都停了、没在等 → 不算在忙')
  ok(hasKeepAwakeWork({ ...idle, sessions: [{ running: false }, { running: true }] }) === true, '保持唤醒：任一会话在跑 → 在忙')
  ok(hasKeepAwakeWork({ ...idle, quotaWaiting: true }) === true, '保持唤醒：会话停下等额度续跑 → 在忙')
  ok(hasKeepAwakeWork({ ...idle, timerWaiting: true }) === true, '保持唤醒：有快到点的计时器 → 在忙')
  ok(hasKeepAwakeWork({ ...idle, runningSubagents: 1 }) === true, '保持唤醒：主会话停下但子代理在跑或等额度 → 在忙')
  ok(KEEP_AWAKE_RELEASE_MS === 30_000, '保持唤醒：停下后 30 秒再放锁')
}

await runSuite(import.meta.url, async (ok) => {
  await runKeepAwakeTests(ok)
})
