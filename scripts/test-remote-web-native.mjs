import './lib/test-isolate.mjs'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

// 网页版装进手机套壳 App（mobile/）后：认得出自己在 App 里，推送状态直接给出「App 里还没做」，
// 不会去走浏览器那套「添加到主屏幕」或注册 Service Worker
await runSuite(import.meta.url, async (ok) => {
  const mod = await importTestBundle({
    stdin: {
      contents: `export { isNativeApp } from './src/web-remote/src/api/native'\nexport { getPushSupportState } from './src/web-remote/src/api/push'`,
      resolveDir: process.cwd(),
      loader: 'ts'
    },
    alias: { '@shared': `${process.cwd()}/src/shared` }
  })

  const hadWindow = 'window' in globalThis
  try {
    delete globalThis.window
    ok(mod.isNativeApp() === false, '没有 window 时不算 App')

    globalThis.window = {}
    ok(mod.isNativeApp() === false, '普通浏览器（没有 Capacitor）不算 App')

    globalThis.window = { Capacitor: { isNativePlatform: () => false } }
    ok(mod.isNativeApp() === false, 'Capacitor 网页模式不算 App')

    globalThis.window = { Capacitor: { isNativePlatform: () => true } }
    ok(mod.isNativeApp() === true, '套壳 App 里认得出来')
    ok(await mod.getPushSupportState() === 'native-app', 'App 里推送状态是 native-app，不去注册 Service Worker')
  } finally {
    if (!hadWindow) delete globalThis.window
  }
})
