import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, lstat, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

const host = {
  name: 'storage-move-boot-host',
  setup(b) {
    b.onResolve({ filter: /^electron$/ }, ({ path }) => ({ path, namespace: 'boot-host' }))
    b.onLoad({ filter: /.*/, namespace: 'boot-host' }, () => ({
      loader: 'js',
      contents: `import { EventEmitter } from 'node:events';
const m=globalThis.__storageMoveBoot;const paths={userData:m.defaultUserData};
export const app=Object.assign(new EventEmitter(),{
  setPath(name,value){m.calls.push(['setPath',name,value]);paths[name]=value},
  getPath(name){return paths[name]},
  requestSingleInstanceLock(){m.calls.push(['lock',paths.userData]);return true},
  whenReady:()=>Promise.resolve(),getLocale:()=>'en'
});
export class BrowserWindow extends EventEmitter {
  constructor(){super();m.closeProgress=()=>{const next=new EventEmitter();app.emit('browser-window-created',{},next);next.emit('show')}}
  loadURL(){return Promise.resolve()}
  setAlwaysOnTop(on){m.calls.push(['top',on])}
  show(){m.calls.push(['show'])}
  focus(){m.calls.push(['focus'])}
  flashFrame(on){m.calls.push(['flash',on])}
  isDestroyed(){return false}
  destroy(){}
  webContents={isLoading:()=>true};
}
export const dialog={showMessageBox:(_w,o)=>{m.calls.push(['dialog',o.detail]);return Promise.resolve({response:0})}};export const nativeTheme={shouldUseDarkColors:false}`
    }))
  }
}

const disk = {
  name: 'storage-move-test-disk',
  setup(b) {
    b.onResolve({ filter: /^node:os$/ }, ({ path, importer }) => importer ? { path, namespace: 'storage-disk' } : undefined)
    b.onLoad({ filter: /.*/, namespace: 'storage-disk' }, () => ({
      loader: 'js',
      contents: `export const homedir=()=>globalThis.__storageMoveBoot.home`
    }))
  }
}

const absent = async (path) => lstat(path).then(() => false, (error) => {
  if (error.code !== 'ENOENT') throw error
  return true
})

await runSuite(import.meta.url, async (ok, compile) => {
  const root = await mkdtemp(join(tmpdir(), 'inkstone-storage-move-boot-'))
  const saved = Object.fromEntries(['YAN_USER_DATA', 'APPDATA', 'YAN_PI_DIR', 'YAN_DATA_DIR', 'YAN_SESSIONS_DIR', 'PORTABLE_EXECUTABLE_DIR'].map((key) => [key, process.env[key]]))
  const restore = () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
  try {
    process.env.APPDATA = join(root, 'appdata')
    process.env.YAN_PI_DIR = join(root, 'pi-agent')

    const isolated = join(root, 'isolated-user-data')
    process.env.YAN_USER_DATA = isolated
    globalThis.__storageMoveBoot = { defaultUserData: join(root, 'default-user-data'), home: join(root, 'home-iso'), calls: [] }
    await (await compile('src/main/storage-move-boot.ts', { plugins: [host, disk] })).storageMoveReady
    const calls = globalThis.__storageMoveBoot.calls
    const lock = calls.find((call) => call[0] === 'lock')
    ok(!!lock, '模块加载时取得单实例锁')
    ok(lock[1] === isolated, '设了 YAN_USER_DATA 时，取锁前 userData 已指向隔离目录，不会和默认实例同锁', JSON.stringify(calls))

    delete process.env.YAN_USER_DATA
    globalThis.__storageMoveBoot = { defaultUserData: join(root, 'default-user-data'), home: join(root, 'home-plain'), calls: [] }
    await (await compile('src/main/storage-move-boot.ts', { plugins: [host, disk] })).storageMoveReady
    const plain = globalThis.__storageMoveBoot.calls
    ok(!plain.some((call) => call[0] === 'setPath' && call[1] === 'userData'), '没设隔离目录时不改 userData', JSON.stringify(plain))
    ok(plain.find((call) => call[0] === 'lock')?.[1] === join(root, 'default-user-data'), '默认实例按默认 userData 取锁')

    delete process.env.YAN_PI_DIR
    delete process.env.YAN_DATA_DIR
    delete process.env.YAN_SESSIONS_DIR
    delete process.env.PORTABLE_EXECUTABLE_DIR

    // Normal data-root pointer move with progress window
    const folder = join(root, 'normal-move')
    const home = join(folder, 'home')
    const from = join(home, '.inkstone')
    const to = join(folder, 'target')
    process.env.APPDATA = join(folder, 'appdata')
    const control = join(process.env.APPDATA, 'yan-desktop')
    const pending = join(control, 'storage-move.json')
    const recordFile = join(control, 'storage-move-result.json')
    const pointerFile = join(control, 'data-root.json')
    const hostState = globalThis.__storageMoveBoot = { defaultUserData: join(folder, 'userdata'), home, calls: [] }
    await mkdir(control, { recursive: true })
    await mkdir(join(from, 'yan'), { recursive: true })
    await writeFile(join(from, 'yan', 'desktop.json'), JSON.stringify({ cwd: from }))
    await writeFile(join(from, 'sample.txt'), 'original fixture')
    await writeFile(pending, JSON.stringify({ target: to }))
    try {
      const mod = await compile('src/main/storage-move-boot.ts', { plugins: [host, disk] })
      await mod.storageMoveReady
    } finally {
      hostState.closeProgress?.()
    }
    const result = JSON.parse(await readFile(recordFile, 'utf8'))
    const pointer = JSON.parse(await readFile(pointerFile, 'utf8'))
    ok(result.ok === true && pointer.root === to, '启动迁移成功并写入 data-root.json', JSON.stringify(result))
    ok(await absent(pending), '完成后清理待迁移请求文件')
    ok(await readFile(join(to, 'sample.txt'), 'utf8') === 'original fixture', '新位置数据完整')
    ok(await readFile(join(result.leftover, 'sample.txt'), 'utf8') === 'original fixture', '旧数据保留在备份目录')

    // Invalid legacy switch marker blocks startup unless YAN_PI_DIR isolates it
    const badFolder = join(root, 'invalid-marker')
    const badHome = join(badFolder, 'home')
    process.env.APPDATA = join(badFolder, 'appdata')
    const badControl = join(process.env.APPDATA, 'yan-desktop')
    await mkdir(badControl, { recursive: true })
    await writeFile(join(badControl, 'storage-move-switch.json'), '{"version":1')
    globalThis.__storageMoveBoot = { defaultUserData: join(badFolder, 'userdata'), home: badHome, calls: [] }
    await assert.rejects(
      (await compile('src/main/storage-move-boot.ts', { plugins: [host, disk] })).storageMoveReady,
      /storage-move-switch\.json/
    )
    process.env.YAN_PI_DIR = join(root, 'isolated-agent')
    await (await compile('src/main/storage-move-boot.ts', { plugins: [host, disk] })).storageMoveReady
    ok(true, '显式使用独立 YAN_PI_DIR 时不碰默认位置或迁移标记')
  } finally {
    restore()
    delete globalThis.__storageMoveBoot
    await rm(root, { recursive: true, force: true })
  }
})
