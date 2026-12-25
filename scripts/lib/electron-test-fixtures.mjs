import { electronStub } from './test-suite.mjs'

export const agentElectronStub = electronStub(undefined, 'fixture')
export const remoteElectronStub = electronStub(undefined, 'fixture')
export const sessionElectronStub = electronStub(undefined, 'fixture')
export const pinnedNetworkElectronStub = electronStub(
  ["export const session = { fromPartition: () => ({ setProxy: async () => {}, resolveProxy: async () => 'DIRECT' }) }"],
  'stub'
)

export function remoteHostElectronStub({ imageIsEmpty = true } = {}) {
  if (imageIsEmpty) return electronStub(undefined, 'electron-stub')
  return electronStub(
    [
      'export const app = { getPath: () => process.env.YAN_USER_DATA, getName: () => "stub", getVersion: () => "0.0.0", whenReady: async () => undefined, on() {}, once() {}, quit() {}, isPackaged: false }',
      'export const nativeImage = { createFromBuffer: () => ({ isEmpty: () => false }), createFromPath: () => ({ isEmpty: () => true }) }',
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
    ],
    'electron-stub'
  )
}
