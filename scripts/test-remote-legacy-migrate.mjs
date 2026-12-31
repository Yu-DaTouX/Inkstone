#!/usr/bin/env node
import './lib/test-isolate.mjs'
import { runSuite } from './lib/test-suite.mjs'
import { testModulePlugin } from './lib/test-module-stubs.mjs'

// 首次启动时把旧版存在网页里的配对搬进主进程。那时主窗口可能还没建好：
// 这一步要是自己开关一个窗口，Electron 会当成「窗口都关了」，应用刚打开就开始退出，会话连不上
const world = globalThis.__legacyWorld = { windows: 0, storage: new Map(), views: [], loaded: [], failLoad: false }

const stubs = testModulePlugin('legacy-migrate-stubs', {
  namespace: 'stub',
  imports: [[/^electron$/, 'electron'], [/\/remote-access$/, 'remote-access']],
  load: (args) => ({
    loader: 'js',
    contents: args.path === 'remote-access'
      ? "export const defaultRemoteWebDir = () => '/web'"
      : [
          'const world = globalThis.__legacyWorld',
          'export class BrowserWindow { constructor() { world.windows += 1 } }',
          `export class WebContentsView {
            constructor(options) {
              const view = { options, closed: 0 }
              world.views.push(view)
              const localStorage = { getItem: (key) => world.storage.get(key) ?? null, removeItem: (key) => { world.storage.delete(key) } }
              this.webContents = {
                loadURL: async (url) => { if (world.failLoad) throw new Error('load failed'); world.loaded.push(url) },
                executeJavaScript: async (code) => new Function('localStorage', 'return ' + code)(localStorage),
                isDestroyed: () => view.closed > 0,
                close: () => { view.closed += 1 }
              }
            }
          }`,
          'export const Notification = class { static isSupported() { return false } }',
          'export const ipcMain = { on() {}, handle() {} }',
          "export const session = { fromPartition: () => ({ protocol: { handle() {} }, setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, on() {}, webRequest: { onBeforeRequest() {}, onHeadersReceived() {} } }) }",
          'export const shell = { openExternal() {} }',
          "export const app = { getPath: () => '.', getAppPath: () => '.', isPackaged: false, on() {} }",
          'export const MessageChannelMain = class {}',
          'export default {}'
        ].join('\n')
  })
})

await runSuite(import.meta.url, async (ok, compile) => {
  const { createRemoteControlPanel } = await compile(null, {
    stdin: { contents: "export { createRemoteControlPanel } from './src/main/remote-control-panel'", resolveDir: process.cwd(), loader: 'ts' },
    plugins: [stubs]
  })
  const KEY = 'inkstone.remote.connections.v1'
  const panel = createRemoteControlPanel({ preloadPath: () => '', mainWindow: () => null, computers: { list: async () => [] }, reveal() {} })
  const last = () => world.views.at(-1)

  const taken = []
  await panel.migrateLegacy(async (raw) => { taken.push(raw) })
  ok(taken.length === 0 && last().closed === 1, '没有旧配对：什么也不搬，视图照样关掉')

  world.storage.set(KEY, JSON.stringify([{ id: 'pc-1' }, { id: 'pc-2' }]))
  await panel.migrateLegacy(async (raw) => {
    ok(world.storage.has(KEY), '主进程收下之前，旧配对还留在网页里')
    taken.push(raw)
  })
  ok(taken.length === 1 && taken[0].map((item) => item.id).join() === 'pc-1,pc-2', '有旧配对：原样交给主进程')
  ok(!world.storage.has(KEY) && last().closed === 1, '收下后从网页里删掉，视图关掉')

  world.storage.set(KEY, JSON.stringify([{ id: 'pc-3' }]))
  const refused = await panel.migrateLegacy(async () => { throw new Error('disk full') }).then(() => null, (error) => error.message)
  ok(refused === 'disk full' && world.storage.has(KEY) && last().closed === 1, '没收下：旧配对不删，留到下次再搬')

  world.storage.set(KEY, '{坏了')
  await panel.migrateLegacy(async (raw) => { taken.push(raw) })
  ok(taken.length === 1 && last().closed === 1, '旧记录坏了：跳过，不报错')

  world.failLoad = true
  const failed = await panel.migrateLegacy(async () => undefined).then(() => null, (error) => error.message)
  ok(failed === 'load failed' && last().closed === 1, '页面没读出来：报给上层下次再试，视图也关掉')

  ok(world.windows === 0, '全程不开窗口，不会被当成「窗口都关了」')
  ok(world.views.every((view) => view.options.webPreferences.sandbox === true && view.options.webPreferences.nodeIntegration === false && view.options.webPreferences.contextIsolation === true), '读旧记录的页面仍在沙盒里')
})
