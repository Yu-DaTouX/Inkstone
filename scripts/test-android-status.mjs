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

  // F-07: 没有 adb 时 watch 同步报错传回调用方，且重启定时器和循环里的异步错误被接住不触发 unhandledRejection
  {
    const rejections = []
    const onRejection = (reason) => rejections.push(reason)
    process.on('unhandledRejection', onRejection)
    const timers = []
    const realSetTimeout = globalThis.setTimeout
    const realClearTimeout = globalThis.clearTimeout
    globalThis.__testAdbPath = null
    globalThis.__testSpawnChildren = []
    const devicesMock = {
      name: 'android-devices-mock',
      setup(b) {
        b.onResolve({ filter: /\/android-paths$/ }, () => ({ path: 'paths', namespace: 'devmock' }))
        b.onResolve({ filter: /^node:child_process$/ }, () => ({ path: 'cp', namespace: 'devmock' }))
        b.onLoad({ filter: /.*/, namespace: 'devmock' }, ({ path }) => ({
          contents: path === 'paths'
            ? `
              export const adbPath = () => globalThis.__testAdbPath
              export const avdMissingImage = () => null
              export const emulatorEnv = () => ({})
              export const emulatorLogPath = () => 'emu.log'
              export const emulatorPath = () => null
            `
            : `
              import { EventEmitter } from 'node:events'
              export function execFile(_cmd, _args, _opts, cb) {
                const fn = typeof _opts === 'function' ? _opts : cb
                fn?.(null, 'Physical size: 1080x1920', '')
              }
              export function spawn() {
                const child = new EventEmitter()
                child.stdout = new EventEmitter()
                child.exitCode = null
                child.kill = () => { child.exitCode = 0 }
                globalThis.__testSpawnChildren.push(child)
                return child
              }
            `
        }))
      }
    }
    try {
      const { AndroidDeviceService } = await compile('src/main/android/android-devices.ts', { plugins: [devicesMock] })
      const devices = new AndroidDeviceService(() => undefined)

      // 1. 无 adb 时 watch 同步抛错传回调用方，且不产生 unhandledRejection
      let threw = false
      try {
        devices.watch('emulator-5554')
      } catch {
        threw = true
      }
      await new Promise((r) => realSetTimeout(r, 20))
      ok(threw, '没有 adb 时 watch 应同步抛错传回调用方')
      ok(rejections.length === 0, '没有 adb 时 watch 不产生 unhandledRejection')

      // 2. 启动后 adb 丢失，退出触发重启定时器时不产生 unhandledRejection
      globalThis.__testAdbPath = 'adb.exe'
      globalThis.setTimeout = (fn, ms) => {
        if (ms >= 1000) {
          const handle = { fn, cleared: false }
          timers.push(handle)
          return handle
        }
        return realSetTimeout(fn, ms)
      }
      globalThis.clearTimeout = (handle) => {
        if (handle && typeof handle === 'object' && 'cleared' in handle) handle.cleared = true
        else realClearTimeout(handle)
      }
      devices.watch('emulator-5554')
      await new Promise((r) => realSetTimeout(r, 20))
      assert.equal(globalThis.__testSpawnChildren.length, 1, '有 adb 时启动 screenrecord 进程')
      globalThis.__testAdbPath = null
      globalThis.__testSpawnChildren[0].emit('exit', 1, null)
      assert.equal(timers.length, 1, '进程退出后安排重启定时器')
      timers[0].fn()
      await new Promise((r) => realSetTimeout(r, 20))
      ok(rejections.length === 0, '重启定时器触发 spawnLoop 失败时不产生 unhandledRejection')
      devices.unwatch()
    } finally {
      globalThis.setTimeout = realSetTimeout
      globalThis.clearTimeout = realClearTimeout
      process.off('unhandledRejection', onRejection)
      delete globalThis.__testAdbPath
      delete globalThis.__testSpawnChildren
    }
  }
})
