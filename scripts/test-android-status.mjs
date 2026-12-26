import { runSuite } from './lib/test-suite.mjs'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, compile) => {
  const mock = {
    name: 'android-status',
    setup(b) {
      b.onResolve({ filter: /\/android-paths$/ }, () => ({ path: 'paths', namespace: 'mock' }))
      b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: `
        export const abi = 'x86_64', WIN = true, MANAGED_JDK = 'fixture'
        export const adbPath = () => null, avdHome = adbPath, emulatorPath = adbPath, exe = adbPath, installedSystemImage = adbPath, systemImageDir = adbPath, tarCommand = adbPath
        export const javaOnPath = () => { globalThis.javaChecks++; return true }
        export const resolveJavaHome = () => globalThis.fixtureJdk, listAvds = () => [], resolveSdkRoot = () => ({ root: 'fixture' })
      ` }))
    }
  }
  const { AndroidSdkService } = await compile('src/main/android/android-sdk.ts', { electron: true, plugins: [mock] })
  const service = Object.create(AndroidSdkService.prototype)
  globalThis.javaChecks = 0
  let now = 1000
  const realNow = Date.now
  Date.now = () => now
  try {
    for (let i = 0; i < 10; i++, now += 700) {
      const state = await service.status()
      assert.equal(state.components.find(c => c.id === 'jdk').detail, 'path')
    }
    assert.equal(globalThis.javaChecks, 1, '10 次 700ms 状态轮询只探测一次 Java')
    now += 31000
    await service.status()
    assert.equal(globalThis.javaChecks, 2, '过期重新探测')
    globalThis.fixtureJdk = 'installed'
    ok((await service.status()).components.some(c => c.path === 'installed'), '新安装的 JDK 立即生效')
  } finally { Date.now = realNow }
})
