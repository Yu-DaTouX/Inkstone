import './lib/test-isolate.mjs'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

// 网页版装进手机套壳 App（mobile/）后：认得出自己在 App 里，推送状态直接给出「App 里还没做」，
// 不会去走浏览器那套「添加到主屏幕」或注册 Service Worker
await runSuite(import.meta.url, async (ok) => {
  const mod = await importTestBundle({
    stdin: {
      contents: `export { isNativeApp, pairScanner, scanPairingCode } from './src/web-remote/src/api/native'\nexport { getPushSupportState } from './src/web-remote/src/api/push'`,
      resolveDir: process.cwd(),
      loader: 'ts'
    },
    alias: { '@shared': `${process.cwd()}/src/shared` }
  })

  const hadWindow = 'window' in globalThis
  try {
    delete globalThis.window
    ok(mod.isNativeApp() === false, '没有 window 时不算 App')
    ok(mod.pairScanner() === null, '非客户端不展示扫一扫')

    globalThis.window = {}
    ok(mod.isNativeApp() === false, '普通浏览器（没有 Capacitor）不算 App')

    globalThis.window = { Capacitor: { isNativePlatform: () => false } }
    ok(mod.isNativeApp() === false, 'Capacitor 网页模式不算 App')

    globalThis.window = { Capacitor: { isNativePlatform: () => true } }
    ok(mod.isNativeApp() === true, '套壳 App 里认得出来')
    ok(await mod.getPushSupportState() === 'native-app', 'App 里推送状态是 native-app，不去注册 Service Worker')
    const cap = globalThis.window.Capacitor
    cap.getPlatform = () => 'android'
    ok(mod.pairScanner() === null, '没有扫码插件的旧 APK 保留粘贴入口')
    const scanner = { scan: async () => ({ text: 'test-pairing-payload' }) }
    cap.Plugins = { InkstonePairScanner: scanner }
    ok(mod.pairScanner() === scanner, '安卓原生桥暴露扫码接口')
    const result = await mod.scanPairingCode(scanner)
    ok(result.kind === 'scanned' && result.text === 'test-pairing-payload', '只返回扫描内容，交给配对页校验')
    scanner.scan = async () => ({})
    ok((await mod.scanPairingCode(scanner)).kind === 'cancelled', '相机返回键不会被误报为扫码失败')
    scanner.scan = async () => { throw Object.assign(new Error('sensitive'), { code: 'PERMISSION_DENIED' }) }
    ok((await mod.scanPairingCode(scanner)).kind === 'denied', '相机授权被拒时单独提示')
    scanner.scan = async () => { throw new Error('sensitive') }
    ok(JSON.stringify(await mod.scanPairingCode(scanner)) === '{"kind":"unavailable"}', '相机异常不透传原始错误或凭据')
    cap.getPlatform = () => 'ios'
    ok(mod.pairScanner() === null, '不在 iOS 展示安卓专用入口')
    cap.getPlatform = () => 'android'
    cap.isNativePlatform = () => false
    ok(mod.pairScanner() === null, '普通网页不展示原生扫码入口')
  } finally {
    if (!hadWindow) delete globalThis.window
  }
})
