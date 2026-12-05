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

export const sessionElectronStub = electronStub("fixture", sessionExports)

export const pinnedNetworkElectronStub = electronStub("stub", [
  "export const session = { fromPartition: () => ({ setProxy: async () => {}, resolveProxy: async () => 'DIRECT' }) }",
])
