import { testModulePlugin } from './test-module-stubs.mjs'

const electronStub = (namespace, contents) => testModulePlugin('electron-stub', {
  namespace,
  imports: [[/^electron$/, 'electron']],
  load: () => ({ loader: 'js', contents: contents.join('\n') })
})

const sessionExports = [
  "export const shell = { openPath: async () => \"\" }",
  "export const app = { getPath: () => process.env.YAN_DATA_DIR, getLocale: () => \"zh-CN\", isPackaged: false, getVersion: () => \"0.0.0\" }",
  "export const dialog = { showMessageBox: async () => ({ response: 1 }) }",
  "export const ipcMain = { handle: () => undefined }",
  "export const BrowserWindow = class {}",
  "export const safeStorage = { isEncryptionAvailable: () => false, encryptString: (value) => Buffer.from(String(value)), decryptString: (value) => Buffer.from(value).toString() }",
  "export const nativeImage = { createFromBuffer: () => ({ isEmpty: () => true, resize: () => ({}) }) }",
]

export const agentElectronStub = electronStub("fixture", [...sessionExports,
  "export const session = { defaultSession: {}, fromPartition: () => ({ setPermissionRequestHandler: () => undefined, setPermissionCheckHandler: () => undefined }) }",
])

export const remoteElectronStub = electronStub("fixture", [
  "export const app = { getPath: () => process.env.YAN_DATA_DIR, getLocale: () => \"zh-CN\", isPackaged: false, getVersion: () => \"0.0.0\" }",
  "export const nativeImage = { createFromBuffer: () => ({ isEmpty: () => true, resize: () => ({}) }) }",
  "export const shell = { openPath: async () => \"\" }",
  "export const safeStorage = { isEncryptionAvailable: () => false, encryptString: (value) => Buffer.from(String(value)), decryptString: (value) => Buffer.from(value).toString() }",
  "export const BrowserWindow = class {}",
  "export const ipcMain = { handle: () => undefined }",
  "export const dialog = { showMessageBox: async () => ({ response: 1 }) }",
  "export const session = { defaultSession: {}, fromPartition: () => ({}) }",
  "export default {}",
])

export const sessionElectronStub = electronStub("fixture", [...sessionExports,
  "export const net = { fetch: async () => { throw new Error(\"unexpected network request\") } }",
])

export const pinnedNetworkElectronStub = electronStub("stub", [
  "export const session = { fromPartition: () => ({ setProxy: async () => {}, resolveProxy: async () => 'DIRECT' }) }",
])

export function remoteHostElectronStub({ imageIsEmpty = true } = {}) {
  return electronStub('electron-stub', [
    'export const app = { getPath: () => process.env.YAN_USER_DATA, getName: () => "stub", getVersion: () => "0.0.0", whenReady: async () => undefined, on() {}, once() {}, quit() {}, isPackaged: false }',
    `export const nativeImage = { createFromBuffer: () => ({ isEmpty: () => ${imageIsEmpty} }), createFromPath: () => ({ isEmpty: () => true }) }`,
    'export const safeStorage = { isEncryptionAvailable: () => false, encryptString: (s) => Buffer.from(String(s)), decryptString: (b) => Buffer.from(b).toString() }',
    'export const BrowserWindow = class { static getAllWindows() { return [] } }',
    'export const Notification = class { static isSupported() { return false } show() {} on() {} }',
    'export const shell = { openExternal: async () => undefined, openPath: async () => undefined, showItemInFolder() {} }',
    'export const ipcMain = { handle() {}, on() {}, removeHandler() {} }',
    'export const dialog = { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showMessageBox: async () => ({ response: 0 }) }',
    'export const clipboard = { readText: () => "", writeText() {} }',
    'export const Menu = { buildFromTemplate: (t) => t, setApplicationMenu() {}, getApplicationMenu: () => null }',
    'export const Tray = class { setToolTip() {} setContextMenu() {} on() {} destroy() {} }',
    'export const screen = { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 }), getAllDisplays: () => [], getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 }) }',
    'export const session = { defaultSession: { setPermissionRequestHandler() {} } }',
    'export default {}'
  ])
}
