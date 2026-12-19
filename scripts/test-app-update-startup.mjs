import './lib/test-isolate.mjs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

const host = {
  name: 'startup-update-host',
  setup(b) {
    b.onResolve({ filter: /^(electron|electron-updater)$/ }, ({ path }) => ({ path, namespace: 'startup-host' }))
    b.onLoad({ filter: /.*/, namespace: 'startup-host' }, ({ path }) => ({
      loader: 'js',
      contents: path === 'electron'
        ? `const m=globalThis.__startupUpdate;export const app={getVersion:()=>m.current,getPath:()=>m.directory,get isPackaged(){return true}};export const net={fetch:async()=>({ok:true,json:async()=>m.release})};export class BrowserWindow{static getAllWindows(){return []}};export const dialog={showMessageBox:async()=>({response:m.dialogResponses?.shift() ?? 1}),showErrorBox(){}}`
        : `import {EventEmitter} from 'node:events';const m=globalThis.__startupUpdate;export const autoUpdater=new EventEmitter();autoUpdater.setFeedURL=()=>autoUpdater.removeAllListeners();autoUpdater.checkForUpdates=async()=>({updateInfo:{version:m.release.tag_name.slice(1)}});autoUpdater.downloadUpdate=async()=>{autoUpdater.emit('update-downloaded',{version:m.release.tag_name.slice(1)})};autoUpdater.quitAndInstall=(...args)=>m.installs.push(args);autoUpdater.getOrCreateDownloadHelper=async()=>({clear:async()=>{m.cacheClears=(m.cacheClears??0)+1}});`
    }))
  }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const settledPhases = new Set(['downloaded', 'current', 'error', 'manual', 'available'])

await runSuite(import.meta.url, async (ok, compile) => {
  const shared = await compile('src/shared/app-update.ts')
  const probe = { pending: '0.3.3', downloaded: '0.3.3', current: '0.3.2', automatic: true, approved: true, busy: false, sinceLaunchMs: 5000 }
  ok(shared.startupInstallDue(probe), '上次已下载的版本在启动时就绪即安装')
  ok(!shared.startupInstallDue({ ...probe, pending: undefined }), '这次运行里才下载完的更新不在中途安装')
  ok(!shared.startupInstallDue({ ...probe, downloaded: '0.3.4' }), '启动时发现更新的版本是新下载，留到退出或下次启动')
  ok(!shared.startupInstallDue({ ...probe, current: '0.3.3' }), '已经是这个版本时不再安装')
  ok(!shared.startupInstallDue({ ...probe, automatic: false }), '关了自动更新不安装')
  ok(!shared.startupInstallDue({ ...probe, approved: false }), '用户没在提示里同意过这个版本时启动不安装')
  ok(!shared.startupInstallDue({ ...probe, busy: true }), '启动时已有任务在跑不安装')
  ok(!shared.startupInstallDue({ ...probe, sinceLaunchMs: shared.STARTUP_INSTALL_WINDOW_MS + 1 }), '启动很久后才就绪的不算启动安装')
  const tried = { version: '0.3.3', from: '0.3.2', count: 1 }
  ok(shared.installRestartRecord(tried, '0.3.3', '0.3.2')?.count === 1, '同一待装版本、同一起始版本的重启安装记录有效')
  ok(!shared.installRestartRecord(tried, '0.3.4', '0.3.2') && !shared.installRestartRecord(tried, '0.3.3', '0.3.1') && !shared.installRestartRecord({ ...tried, count: 'x' }, '0.3.3', '0.3.2'), '待装版本或当前版本变了、记录损坏时作废')
  ok(!shared.installRestartsExhausted(tried) && shared.installRestartsExhausted({ ...tried, count: shared.MAX_INSTALL_RESTARTS }), '重启安装达到上限才停')
  ok(shared.compareAppVersions('0.19.3-rc.1', '0.19.3') < 0 && shared.compareAppVersions('0.19.3-rc.2', '0.19.3-rc.1') > 0 && shared.compareAppVersions('0.19.10', '0.19.9') > 0 && shared.compareAppVersions('v0.19.3', '0.19.3') === 0, 'compareAppVersions 正确比较 semver 与 prerelease')
  const exeTried = { version: '0.3.3', from: '0.3.2', count: 2, exe: 'C:\\CopyA\\Inkstone.exe' }
  ok(shared.installRestartRecord(exeTried, '0.3.3', '0.3.2', 'c:/copya/inkstone.exe')?.count === 2, '同一程序路径（大小写/斜杠规范化后）命中熔断记录')
  ok(!shared.installRestartRecord(exeTried, '0.3.3', '0.3.2', 'D:\\CopyB\\Inkstone.exe'), '另一份程序路径不误命中其他安装副本的记录')

  const directory = await mkdtemp(join(tmpdir(), 'inkstone-startup-update-'))
  const prefsFile = join(directory, 'update-preferences.json')
  const model = { directory, current: '0.3.2', installs: [], release: { tag_name: 'v0.3.3', assets: [{ name: 'latest.yml' }], html_url: '' } }
  globalThis.__startupUpdate = model
  try {
    const mod = await compile('src/main/app-update.ts', { plugins: [host] })
    let backups = 0
    let backupFails = false
    const backup = async () => {
      backups++
      if (backupFails) throw new Error('disk full')
      return { file: 'b.zip' }
    }
    const exits = []
    const requestExit = async (source) => { exits.push(source); return true }
    const launch = async (busy = false) => {
      const handlers = new Map()
      const control = mod.registerAppUpdate({ handle: (channel, fn) => handlers.set(channel, fn) }, () => busy, requestExit, backup, { verifyDownload: async () => null })
      const call = (name, ...args) => handlers.get(`yan:update:${name}`)(...args)
      const deadline = Date.now() + 20_000
      for (let status = await call('status'); Date.now() < deadline && status.automatic && !settledPhases.has(status.phase); status = await call('status')) await wait(10)
      await wait(20)
      await call('automatic', (await call('status')).automatic)
      return { call, control }
    }
    const prefsWhen = async (accept) => {
      const deadline = Date.now() + 20_000
      for (;;) {
        const prefs = await readFile(prefsFile, 'utf8').then((text) => JSON.parse(text), () => null)
        if ((prefs && accept(prefs)) || Date.now() > deadline) return prefs ?? {}
        await wait(10)
      }
    }

    await launch()
    ok(exits.length === 0 && model.installs.length === 0, '第一次发现并下载完更新时不请求退出安装')
    ok((await prefsWhen((prefs) => prefs.pending === '0.3.3')).pending === '0.3.3', '记下已下载待装的版本')

    model.installs = []
    await launch(true)
    ok(exits.length === 0 && model.installs.length === 0, '下次启动时有任务在跑就不装，留到退出时')

    model.installs = []
    backupFails = true
    const before = backups
    await launch()
    ok(exits.length === 0 && model.installs.length === 0 && backups === before + 1, '启动时备份失败不退出安装')
    backupFails = false

    model.installs = []
    const resumed = await launch()
    ok(exits.join(',') === 'startup' && model.installs.length === 0, '下次启动时备份后只请求协调退出')
    const backupCount = backups
    const preparedStartup = await resumed.control.prepareInstallOnQuit()
    ok(preparedStartup.install && backups === backupCount, '启动续装预检复用成功备份，不重复备份')
    ok(resumed.control.installAfterShutdown() && !resumed.control.installAfterShutdown() && JSON.stringify(model.installs) === '[[true,true]]', '启动续装完成清理后显式安装一次并重新打开')

    ok((await prefsWhen((prefs) => prefs.installTried?.count === 1)).installTried?.count === 1, '请求重启安装前记下第一次尝试')

    exits.length = 0
    model.installs = []
    const retried = await launch()
    ok(exits.join(',') === 'startup', '重启后版本没变，再尝试一次启动安装')
    retried.control.cancelInstallPreparation()
    const second = await prefsWhen((prefs) => prefs.installTried?.count === 2)
    ok(second.installTried?.count === 2 && second.installTried?.from === '0.3.2', '第二次尝试计数', JSON.stringify(second))

    exits.length = 0
    const stalled = await launch()
    ok(exits.length === 0 && model.installs.length === 0, '重启安装两次版本仍没变时停止启动自动安装，不再循环重启')
    ok((await prefsWhen((prefs) => prefs.installTried?.notified === true)).installTried?.notified === true, '停止后只提示一次')
    const quitPrepared = await stalled.control.prepareInstallOnQuit()
    ok(!quitPrepared.install, '停止后普通退出也不再自动运行安装器')
    const stalledStatus = await stalled.call('status')
    ok(stalledStatus.phase === 'downloaded' && !stalledStatus.scheduled && stalledStatus.installStalled, '停止后不显示预约，仍可在设置里手动点安装')

    exits.splice(0, exits.length, 'startup')
    model.installs = []
    model.current = '0.3.3'
    await launch()
    const cleared = await prefsWhen((prefs) => prefs.pending === undefined && prefs.installTried === undefined)
    ok(model.installs.length === 0 && cleared.pending === undefined && cleared.installTried === undefined, '装好后启动清掉待装与重启尝试记录，不重复安装', `installs=${model.installs.length} prefs=${JSON.stringify(cleared)}`)

    await writeFile(prefsFile, JSON.stringify({ automatic: true, pending: '0.3.4', approved: '0.3.4' }))
    model.release = { ...model.release, tag_name: 'v0.3.4' }
    const handlers = new Map()
    let finishBackup
    let signalBackup
    const backupStarted = new Promise((resolve) => { signalBackup = resolve })
    const control = mod.registerAppUpdate({ handle: (name, fn) => handlers.set(name, fn) }, () => false, requestExit, () => new Promise((finish) => {
      finishBackup = finish
      signalBackup()
    }), { verifyDownload: async () => null })
    await Promise.race([backupStarted, wait(2000).then(() => { if (!finishBackup) throw Error('startup backup did not begin') })])
    await handlers.get('yan:update:automatic')(false)
    finishBackup({ file: 'b.zip' })
    await wait(20)
    ok(exits.length === 1 && model.installs.length === 0, '启动备份期间关闭自动更新，备份完成后不请求安装退出')

    const reenabled = await handlers.get('yan:update:automatic')(true)
    ok(!reenabled.scheduled && !(await control.prepareInstallOnQuit()).install, '启动备份期间取消的自动预约不会被重新打开开关恢复')
    await handlers.get('yan:update:installLater')('0.3.4', true)
    finishBackup = undefined
    const preparing = control.prepareInstallOnQuit()
    if (!finishBackup) throw Error('quit backup did not begin')
    await handlers.get('yan:update:automatic')(false)
    finishBackup({ file: 'b.zip' })
    const prepared = await preparing
    ok(!prepared.install && prepared.reason === 'disabled', '退出备份期间关闭自动更新，不授权退出安装')

    await handlers.get('yan:update:automatic')(true)
    await handlers.get('yan:update:installLater')('0.3.4', true)
    const preparingAgain = control.prepareInstallOnQuit()
    finishBackup({ file: 'b.zip' })
    ok((await preparingAgain).install, '自动退出安装已完成预检')
    await handlers.get('yan:update:automatic')(false)
    ok(!control.installAfterShutdown() && model.installs.length === 0, '通过预检后关闭自动更新，仍然不启动安装器')

    await writeFile(prefsFile, JSON.stringify({ automatic: false, pending: '0.3.4' }))
    model.release = { ...model.release, tag_name: 'v0.3.4' }
    model.installs = []
    const { call } = await launch()
    await call('download', '0.3.4')
    ok(model.installs.length === 0, '关了自动更新时启动不安装')

    // A failed one-shot restart must not silently become an install on quit or on next start.
    await writeFile(prefsFile, JSON.stringify({ automatic: true }))
    exits.length = 0
    model.dialogResponses = [0, 1]
    backupFails = true
    const cancelled = await launch()
    backupFails = false
    ok((await cancelled.call('status')).error && model.dialogResponses.length === 0, '点「现在重启」后备份失败，用户确实点了取消')
    const afterCancel = JSON.parse(await readFile(prefsFile, 'utf8'))
    ok(afterCancel.pending === '0.3.4' && !afterCancel.approved, '取消重启不留下持久安装授权，仍保留下载')
    ok(!(await cancelled.control.prepareInstallOnQuit()).install && !cancelled.control.installAfterShutdown(), '取消重启后正常退出不偷装')
    model.dialogResponses = [2]
    await launch()
    ok(!model.dialogResponses.length && !exits.length && !model.installs.length, '下次启动重新询问，不自动安装')

    // The explicit manual choice is good for this quit only, not for automatic startup.
    await writeFile(prefsFile, JSON.stringify({ automatic: false }))
    const onQuit = await launch()
    model.dialogResponses = [1]
    await onQuit.call('check')
    await onQuit.call('download', '0.3.4')
    await onQuit.call('automatic', false)
    const manualPrefs = JSON.parse(await readFile(prefsFile, 'utf8'))
    ok(!manualPrefs.approved && !manualPrefs.automatic && !model.dialogResponses.length, '关闭自动更新后手动选「退出时安装」不记成启动续装授权')
    ok((await onQuit.control.prepareInstallOnQuit()).install && onQuit.control.installAfterShutdown() && !onQuit.control.installAfterShutdown(), '手动选「退出时安装」只在清理后执行一次')
    ok(JSON.stringify(model.installs) === '[[true,false]]' && !exits.length, '手动退出安装不重启')
    await onQuit.call('automatic', false)
    model.installs = []

    // Dual-copy isolation: another copy (copy-a) stalled on 0.3.2 -> 0.3.4, while current exe launches at 0.3.4
    const otherExe = 'c:/other-copy/inkstone.exe'
    await writeFile(prefsFile, JSON.stringify({
      automatic: false,
      pending: '0.3.4',
      pendingExe: otherExe,
      installTriedByExe: { [otherExe]: { version: '0.3.4', from: '0.3.2', count: 2, exe: otherExe, notified: true } }
    }))
    model.current = '0.3.4'
    await launch()
    const afterOther = JSON.parse(await readFile(prefsFile, 'utf8'))
    ok(afterOther.installTriedByExe?.[otherExe]?.count === 2 && afterOther.pendingExe === otherExe, '新版副本启动不会清掉另一份旧副本的重启熔断记录', JSON.stringify(afterOther))

    // 启动时清安装包缓存：还有待装版本时不清，已经装上（当前版本不低于待装版本）时清
    await writeFile(prefsFile, JSON.stringify({ automatic: false, pending: '0.3.5' }))
    model.current = '0.3.4'
    let clearsBefore = model.cacheClears ?? 0
    await launch()
    ok((model.cacheClears ?? 0) === clearsBefore, '还有没装的待装版本时启动不清安装包缓存')
    await writeFile(prefsFile, JSON.stringify({ automatic: false, pending: '0.3.4' }))
    clearsBefore = model.cacheClears ?? 0
    await launch()
    ok((model.cacheClears ?? 0) === clearsBefore + 1, '待装版本已经装上时启动清掉安装包缓存')

    // 已下载、没装时又发布了更新的版本：照样检查，下更新的那个替换掉
    await writeFile(prefsFile, JSON.stringify({ automatic: true }))
    model.release = { ...model.release, tag_name: 'v0.3.5' }
    model.dialogResponses = [2, 2, 2]
    exits.length = 0
    model.installs = []
    const waiting = await launch()
    ok((await waiting.call('status')).phase === 'downloaded' && (await prefsWhen((prefs) => prefs.pending === '0.3.5')).pending === '0.3.5', '启动下载了 0.3.5，选了稍后，等着装')
    const same = await waiting.call('check')
    ok(same.phase === 'downloaded' && same.latest === '0.3.5', '已下载的就是最新版时再检查，保持待装')
    model.release = { ...model.release, tag_name: 'v0.3.6' }
    await waiting.call('check')
    const deadline = Date.now() + 5000
    let replaced = await waiting.call('status')
    while (Date.now() < deadline && !(replaced.phase === 'downloaded' && replaced.latest === '0.3.6')) { await wait(10); replaced = await waiting.call('status') }
    ok(replaced.phase === 'downloaded' && replaced.latest === '0.3.6', '有待装包时发布了更新的版本，检查后改下新版本', JSON.stringify(replaced))
    ok((await prefsWhen((prefs) => prefs.pending === '0.3.6')).pending === '0.3.6' && !exits.length && !model.installs.length, '待装版本换成新的，不会自动重启安装')
    await waiting.call('automatic', false)
  } finally {
    delete globalThis.__startupUpdate
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})
