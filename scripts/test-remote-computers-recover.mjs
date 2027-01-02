import './lib/test-isolate.mjs'
import { createServer } from 'node:http'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withTestDir } from './lib/test-env.mjs'
import { testModulePlugin } from './lib/test-module-stubs.mjs'
import { runSuite } from './lib/test-suite.mjs'

// 控制端先开、被控端后开：重连后要重新问一遍对方，不能只握手就算在线
const electronStub = testModulePlugin('electron-stub', {
  namespace: 'electron-stub',
  imports: [[/^electron$/, 'electron']],
  load: () => ({
    contents: [
      'export const safeStorage = { isEncryptionAvailable: () => false }',
      "export const app = { getPath: () => process.env.TEMP || '.', getAppPath: () => '.', isPackaged: false, on() {} }",
      'export const Notification = class { static isSupported() { return false } }',
      'export const shell = { openExternal() {} }',
      'export const nativeImage = {}',
      'export const BrowserWindow = class {}',
      'export const WebContentsView = class {}',
      'export const protocol = { handle() {} }',
      'export const net = {}',
      'export const ipcMain = { on() {}, handle() {} }',
      'export const session = { fromPartition() { return {} } }',
      'export default {}'
    ].join('\n'),
    loader: 'js'
  })
})

const freePort = () => new Promise((resolve) => {
  const s = createServer()
  s.listen(0, '127.0.0.2', () => { const { port } = s.address(); s.close(() => resolve(port)) })
})

async function until(check, ms = 8000) {
  const deadline = Date.now() + ms
  for (;;) {
    if (await check()) return true
    if (Date.now() > deadline) return false
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

await runSuite(import.meta.url, async (ok, compile) => {
  const S = await compile(null, {
    stdin: {
      contents: `
        export { createRemoteComputers } from './src/main/remote-computers'
        export { remoteTargets } from './src/main/remote-targets'
        export { RemoteAccess } from './src/main/remote-access'
      `,
      resolveDir: process.cwd(),
      loader: 'ts'
    },
    plugins: [electronStub]
  })
  await withTestDir('inkstone-remote-recover-', async (dataDir) => {
    const staticDir = join(dataDir, 'web')
    await mkdir(staticDir, { recursive: true })
    await writeFile(join(staticDir, 'index.html'), '<!doctype html><title>Inkstone</title>', 'utf8')
    const port = await freePort()
    Object.assign(process.env, { YAN_REMOTE_ENABLE: '1', YAN_REMOTE_HOST: '127.0.0.2', YAN_REMOTE_PORT: String(port) })
    const handlers = { async sshInfo() { return { user: 'tester', port: 22, hostKeys: [] } } }
    const openHost = async () => {
      const access = new S.RemoteAccess(dataDir, handlers, () => undefined, { staticDir, ssh: { platform: 'linux' } })
      await access.apply({ enabled: true, bind: '127.0.0.2', port })
      return access
    }
    const openController = () => S.createRemoteComputers({
      file: join(dataDir, 'control', 'computers.json'), sshDir: join(dataDir, 'control', 'ssh'),
      deviceName: () => '书房电脑', retryMs: 50, resyncMs: 100,
      ssh: { platform: 'linux', launch: () => undefined, linuxTerminal: () => null, restrictFile: async () => undefined }
    })
    let access = await openHost()
    let computers = openController()
    try {
      await access.relayPair()
      const paired = await computers.pair((await access.status()).relay.pairing.link)
      ok(paired.ok, '完成配对')
      const { deviceId } = (await computers.connections())[0]
      await access.setDeviceSsh(deviceId, true)
      await access.sshSetup.idle()
      computers.close()
      await access.stop()

      computers = openController()
      await computers.start()
      ok(await until(async () => (await computers.list())[0].state === 'offline'), '被控端没开机时显示离线')
      access = await openHost()
      ok(await until(async () => (await computers.list())[0].state === 'online'), '被控端开机后自动连上')
      ok(await until(async () => (await S.remoteTargets(computers)).some((t) => t.online && t.alias.startsWith('inkstone-'))),
        '自动连上后 SSH 目标可用，不用手动刷新', JSON.stringify(await computers.list()))

      await access.setDeviceSsh(deviceId, false)
      ok(await until(async () => (await computers.list())[0].ssh === null), '连着时对方关掉 SSH，控制端会跟上')
      await access.setDeviceSsh(deviceId, true)
      ok(await until(async () => !!(await computers.list())[0].ssh), '连着时对方重新打开 SSH，控制端也会跟上')
    } finally {
      computers.close()
      await access.stop().catch(() => undefined)
    }
  })
})
