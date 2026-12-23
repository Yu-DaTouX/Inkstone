import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { importTestBundle } from './lib/test-bundle.mjs'

// 真实的设置注册、校验和副作用分派；不访问本机设置、Electron 或 MCP 服务。
const mocks = {
  electron: 'app dialog session shell',
  '../pi-runtime-prefs': 'readPiNativeSettings readPiRuntimePrefs writePiNativeSettings',
  '../net/pinned-network': 'pinnedGuardStatus pinnedRoutingStatus',
  '../storage-move': 'cancelStorageMove scheduleStorageMove storageInfo storageSize syncFolderService trashOldStorageCopy',
  '../login-startup': 'loginStartup',
  '../session-speed': 'setSessionSpeed'
}
const modules = Object.fromEntries(Object.entries(mocks).map(([path, names]) => [path,
  names.split(' ').map(name => `export const ${name} = () => { throw Error('Unexpected ${name}') }`).join('\n')]))
modules['../settings'] = `
  let state = {permissionMode:'danger',guardOutsideWrites:true,responseDetail:'standard',projects:[{cwd:'private'}],remoteAccess:{enabled:true}}
  export const getSettings = async () => state
  export const patchSettings = async patch => state = {...state,...patch}
  export const validateRendererSettingsPatch = raw => raw
  export const updateSettings = async fn => patchSettings(fn(state))`
modules['../computer-use'] = `
  export const computerUseModeTightens = (from,to) => from!=='danger' && to==='danger'
  export const computerUseStopSync = reason => reason
  export const refreshComputerUseEntry = async () => true`
const { registerSettingsIpc } = await importTestBundle({
  entryPoints: ['src/main/ipc/settings-ipc.ts'], plugins: [{
    name: 'isolated-preferences', setup(build) {
      build.onResolve({ filter: /.*/ }, args => Object.hasOwn(modules, args.path) ? { path: args.path, namespace: 'fixture' } : undefined)
      build.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: modules[args.path] }))
    }
  }]
})
const handlers = new Map(), pushes = [], reloads = [], details = []
const remote = registerSettingsIpc({ handle: (name, fn) => handlers.set(name, fn) }, {
  refreshPackageProjectRoots() {}, push: msg => pushes.push(msg),
  runners: () => ({ reloadMcpServers: async reason => reloads.push(reason) }),
  setResponseDetail: v => details.push(v), reportMainError: (_, e) => { throw e }
})
const desktop = handlers.get('yan:patchSettings')
const widen = { key: 'permissionMode', expected: 'danger', value: 'all' }
assert.equal((await remote(widen)).status, 400)
assert.equal((await remote({ ...widen, confirmed: true, remoteAccess: {} })).status, 400)
assert.equal((await remote({ key: 'guardOutsideWrites', expected: true, value: false })).status, 400)
assert.equal((await remote({ key: 'guardAllowRoots', expected: false, value: true, confirmed: true })).status, 400)
assert.equal((await remote({ key: '__proto__', expected: false, value: true })).status, 400)
assert.equal((await remote({ key: 'checkpointsEnabled', expected: true, value: 'false' })).status, 400)
assert.equal(pushes.length, 0)
const opened = await remote({ ...widen, confirmed: true })
assert.equal(opened.data.permissionMode, 'all')
assert.deepEqual(pushes.at(-1), { ch: 'remote-preferences', payload: opened.data })
assert.equal('projects' in opened.data || 'remoteAccess' in opened.data, false)
assert.equal((await remote({ ...widen, confirmed: true })).code, 'settings_changed')
const full = { key: 'permissionMode', expected: 'all', value: 'open' }
assert.equal((await remote(full)).status, 400, '第二档到全部放开仍要确认')
assert.equal((await remote({ ...full, confirmed: true })).data.permissionMode, 'open')
assert.equal((await remote({ key: 'permissionMode', expected: 'open', value: 'all' })).data.permissionMode, 'all', '收紧到第二档不用确认')
const tightened = await remote({ key: 'permissionMode', expected: 'all', value: 'danger' })
assert.equal(tightened.data.permissionMode, 'danger')
assert.ok(reloads.includes('tightened'), '收紧权限后立即通知电脑操作服务')
await desktop({ responseDetail: 'brief' })
assert.equal((await remote({ key: 'responseDetail', expected: 'standard', value: 'detailed' })).status, 409)
assert.equal((await remote()).data.responseDetail, 'brief', '旧页面不得覆盖其他客户端的修改')
assert.equal((await remote({ key: 'responseDetail', expected: 'brief', value: 'detailed' })).ok, true)
assert.deepEqual(details, ['brief', 'detailed'], '远程修改与桌面入口触发相同副作用')
