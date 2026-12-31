import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, lstat, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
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
  requestSingleInstanceLock(){m.calls.push(['lock',paths.userData]);return m.lock!==false},
  whenReady:()=>Promise.resolve(),getLocale:()=>'en',getName:()=>'Inkstone',
  relaunch(options){m.calls.push(['relaunch',options?.args??null])},
  exit(code){m.calls.push(['exit',code])}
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
export const dialog={showMessageBox:(_w,o)=>{m.calls.push(['dialog',o.detail,o.buttons,o.message]);return Promise.resolve({response:m.responses?.length?m.responses.shift():0})}};export const nativeTheme={shouldUseDarkColors:false}`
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

    globalThis.__storageMoveBoot = { defaultUserData: join(root, 'default-user-data'), home: join(root, 'home-second'), calls: [], lock: false }
    const second = await compile('src/main/storage-move-boot.ts', { plugins: [host, disk] })
    await second.storageMoveReady
    ok(second.hasSingleInstanceLock === false, '没抢到锁时把结果交给入口，由入口退出')
    ok(JSON.stringify(globalThis.__storageMoveBoot.calls.map((call) => call[0])) === '["lock"]', '没抢到锁的进程只请求一次锁，也不碰数据', JSON.stringify(globalThis.__storageMoveBoot.calls))

    const mainDir = join(import.meta.dirname, '..', 'src', 'main')
    const lockCallers = []
    for (const file of await readdir(mainDir, { recursive: true })) {
      if (!file.endsWith('.ts')) continue
      const hits = (await readFile(join(mainDir, file), 'utf8')).match(/\.requestSingleInstanceLock\(/g)?.length ?? 0
      if (hits) lockCallers.push(`${file}×${hits}`)
    }
    ok(lockCallers.join() === 'storage-move-boot.ts×1', '整个主进程只请求一次锁：每多一次，已开着的窗口就多执行一遍同样的指令', lockCallers.join())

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

    // The target is a disposable copy: a failed rebase must not activate it.
    const invalid = join(root, 'failed-rebase')
    const invalidHome = join(invalid, 'home')
    const invalidSource = join(invalidHome, '.inkstone', 'pi-agent', 'sessions')
    const invalidControl = join(invalid, 'appdata', 'yan-desktop')
    const invalidTarget = join(invalid, 'target')
    process.env.APPDATA = join(invalid, 'appdata')
    globalThis.__storageMoveBoot = { defaultUserData: join(invalid, 'userdata'), home: invalidHome, calls: [] }
    await mkdir(invalidSource, { recursive: true })
    await mkdir(invalidControl, { recursive: true })
    await writeFile(join(invalidSource, 'failed.jsonl'), Buffer.from([0xff]))
    await writeFile(join(invalidControl, 'storage-move.json'), JSON.stringify({ target: invalidTarget }))
    const failed = await (await compile('src/main/storage-move.ts', { plugins: [disk] })).runPendingStorageMove()
    ok(!failed?.ok && failed?.error.includes('failed.jsonl') && await absent(join(invalidControl, 'data-root.json')), '路径重写失败不改数据目录指针', JSON.stringify(failed))
    ok((await readFile(join(invalidSource, 'failed.jsonl'))).equals(Buffer.from([0xff])), '迁移失败原目录仍完整可用')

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
    delete process.env.YAN_PI_DIR

    const settles = (promise, ms = 1500) => Promise.race([promise.then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), ms))])

    // 已受影响的用户：新目录里已有空启动写下的 desktop.json，但没有迁移标记，启动时仍要迁移
    const victim = join(root, 'victim')
    const victimHome = join(victim, 'home')
    process.env.APPDATA = join(victim, 'appdata')
    await mkdir(join(victimHome, '.pi', 'agent', 'yan'), { recursive: true })
    await mkdir(join(victimHome, '.pi', 'agent', 'sessions', '--p--'), { recursive: true })
    await writeFile(join(victimHome, '.pi', 'agent', 'yan', 'desktop.json'), '{"real":true}')
    await writeFile(join(victimHome, '.pi', 'agent', 'sessions', '--p--', 'old.jsonl'), '{}\n')
    await mkdir(join(victimHome, '.inkstone', 'yan'), { recursive: true })
    await writeFile(join(victimHome, '.inkstone', 'yan', 'desktop.json'), '{"empty":true}')
    globalThis.__storageMoveBoot = { defaultUserData: join(victim, 'userdata'), home: victimHome, calls: [], responses: [0] }
    ok(await settles((await compile('src/main/storage-move-boot.ts', { plugins: [host, disk] })).storageMoveReady), '迁移成功后照常继续启动')
    globalThis.__storageMoveBoot.closeProgress?.()
    ok(existsSync(join(victimHome, '.inkstone', '.inkstone-migrated.json')) && existsSync(join(victimHome, '.inkstone', 'pi-agent', 'sessions', '--p--', 'old.jsonl')), '没有迁移标记就重新迁移，不再因为新目录有 desktop.json 而跳过')
    ok(JSON.parse(await readFile(join(victimHome, '.inkstone', 'yan', 'desktop.json'), 'utf8')).real === true, '受影响用户重新启动后看到的是旧数据')

    // 上次在原地改名后、提交前退出：旧联接位置不再有 yan，重启要按原选择继续而非启动默认空目录。
    const interrupted = join(root, 'interrupted-relocated')
    const interruptedHome = join(interrupted, 'home')
    const legacyLink = join(interruptedHome, '.pi', 'agent')
    const source = join(interrupted, 'previous-data')
    const destination = `${source}-inkstone`
    const aside = join(destination, 'before-migration-fixture')
    process.env.APPDATA = join(interrupted, 'appdata')
    await mkdir(source, { recursive: true })
    await mkdir(join(interruptedHome, '.pi'), { recursive: true })
    await symlink(source, legacyLink, 'junction')
    await mkdir(join(destination, 'yan'), { recursive: true })
    await mkdir(join(destination, 'pi-agent', 'sessions'), { recursive: true })
    await mkdir(join(aside, 'pi-agent', 'sessions'), { recursive: true })
    await writeFile(join(destination, 'yan', 'desktop.json'), JSON.stringify({ cwd: join(source, 'yan') }))
    await writeFile(join(destination, 'pi-agent', 'sessions', 'old.jsonl'), '{}\n')
    await writeFile(join(aside, 'pi-agent', 'sessions', 'new.jsonl'), '{}\n')
    await writeFile(join(destination, '.inkstone-migrating.json'), JSON.stringify({ version: 2, from: source, choice: 'move', entries: ['sessions', 'yan'], asideDir: aside }))
    const interruptedHost = globalThis.__storageMoveBoot = { defaultUserData: join(interrupted, 'userdata'), home: interruptedHome, calls: [] }
    try {
      ok(await settles((await compile('src/main/storage-move-boot.ts', { plugins: [host, disk] })).storageMoveReady), '中断后重启能完成迁移并继续启动')
    } finally {
      interruptedHost.closeProgress?.()
    }
    const resumedPointer = JSON.parse(await readFile(join(process.env.APPDATA, 'yan-desktop', 'data-root.json'), 'utf8'))
    const resumedMarker = JSON.parse(await readFile(join(destination, '.inkstone-migrated.json'), 'utf8'))
    ok(resumedPointer.root === destination && resumedMarker.choice === 'move' && resumedMarker.yanMovedInPlace && !interruptedHost.calls.some(([call]) => call === 'dialog'), '从记录恢复原选择并切换到同盘新位置，无需再询问迁移方式', JSON.stringify(resumedMarker))
    ok(await absent(join(interruptedHome, '.inkstone')) && await absent(join(destination, '.inkstone-migrating.json')), '不创建默认数据目录，迁移完成后清除进行中记录')
    ok(JSON.parse(await readFile(join(destination, 'yan', 'desktop.json'), 'utf8')).cwd === join(destination, 'yan') && existsSync(join(destination, 'pi-agent', 'sessions', 'new.jsonl')), '续迁仍改写旧路径并恢复此前隔离的新会话')

    // 迁移失败：不进入主窗口，可选「暂时从旧位置打开」
    const broken = join(root, 'broken')
    const brokenHome = join(broken, 'home')
    const brokenLegacy = join(brokenHome, '.pi', 'agent')
    process.env.APPDATA = join(broken, 'appdata')
    await mkdir(join(brokenLegacy, 'yan'), { recursive: true })
    await writeFile(join(brokenLegacy, 'yan', 'desktop.json'), '{}')
    await writeFile(join(brokenHome, '.inkstone'), 'not a folder')
    globalThis.__storageMoveBoot = { defaultUserData: join(broken, 'userdata'), home: brokenHome, calls: [], responses: [0, 1] }
    const brokenReady = (await compile('src/main/storage-move-boot.ts', { plugins: [host, disk] })).storageMoveReady
    ok(!(await settles(brokenReady)), '迁移失败时启动停住，不打开空目录')
    const brokenCalls = globalThis.__storageMoveBoot.calls
    const failureBox = brokenCalls.filter((call) => call[0] === 'dialog').at(-1)
    ok(failureBox?.[2]?.length === 3 && /Retry/.test(failureBox[2][0]) && /old location/.test(failureBox[2][1]) && failureBox[1].includes(brokenLegacy), '失败弹窗给出重试 / 暂用旧位置 / 退出，并写明旧数据位置', JSON.stringify(failureBox))
    const relaunch = brokenCalls.find((call) => call[0] === 'relaunch')
    ok(!!relaunch && relaunch[1].includes(`--yan-pi-dir=${brokenLegacy}`) && relaunch[1].includes(`--yan-data-dir=${join(brokenLegacy, 'yan')}`) && brokenCalls.some((call) => call[0] === 'exit'), '选暂用旧位置时带旧目录参数重启', JSON.stringify(relaunch))

    const damaged = join(root, 'damaged-pointer')
    process.env.APPDATA = join(damaged, 'appdata')
    const brokenPointerControl = join(process.env.APPDATA, 'yan-desktop')
    const badPointer = join(brokenPointerControl, 'data-root.json')
    await mkdir(brokenPointerControl, { recursive: true })
    await writeFile(badPointer, '{')
    await writeFile(join(brokenPointerControl, 'storage-move.json'), JSON.stringify({ target: join(damaged, 'dest') }))
    const pointerHost = globalThis.__storageMoveBoot = { defaultUserData: join(damaged, 'userdata'), home: join(damaged, 'home'), calls: [], responses: [0, 2] }
    const pointerReady = (await compile('src/main/storage-move-boot.ts', { plugins: [host, disk] })).storageMoveReady
    ok(!(await settles(pointerReady)) && pointerHost.calls.filter(c => c[0] === 'dialog' && c[3]?.includes(badPointer)).length === 2 &&
      existsSync(join(brokenPointerControl, 'storage-move.json')) && !existsSync(join(pointerHost.home, '.inkstone')), '坏指针先显示原有对话框，重试和退出不消费预约、不写默认根')
    pointerHost.responses = [1]
    const defaultReady = (await compile('src/main/storage-move-boot.ts', { plugins: [host, disk] })).storageMoveReady
    ok(!(await settles(defaultReady)) && pointerHost.calls.some(c => c[0] === 'relaunch') && !existsSync(badPointer) &&
      (await readdir(brokenPointerControl)).some(name => name.startsWith('data-root.json.corrupt-')), '用户选默认位置时先留存坏指针再重启')

    // 数据目录指针指向不存在的位置：拦住启动，不在那里新建空数据
    const lost = join(root, 'lost-pointer')
    process.env.APPDATA = join(lost, 'appdata')
    await mkdir(join(process.env.APPDATA, 'yan-desktop'), { recursive: true })
    await writeFile(join(process.env.APPDATA, 'yan-desktop', 'data-root.json'), JSON.stringify({ version: 1, root: join(lost, 'unplugged-drive', 'inkstone') }))
    globalThis.__storageMoveBoot = { defaultUserData: join(lost, 'userdata'), home: join(lost, 'home'), calls: [], responses: [2] }
    const lostReady = (await compile('src/main/storage-move-boot.ts', { plugins: [host, disk] })).storageMoveReady
    ok(!(await settles(lostReady)), '指针目录不存在时启动停住')
    const lostCalls = globalThis.__storageMoveBoot.calls
    ok(lostCalls.some((call) => call[0] === 'dialog' && call[2]?.includes('Use default location')) && lostCalls.some((call) => call[0] === 'exit') && !existsSync(join(lost, 'unplugged-drive')), '弹窗提示重试 / 改用默认位置 / 退出，选退出就退出且不建空目录', JSON.stringify(lostCalls))
  } finally {
    restore()
    delete globalThis.__storageMoveBoot
    await rm(root, { recursive: true, force: true })
  }
})
