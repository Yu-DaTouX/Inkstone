import './lib/test-isolate.mjs'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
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
        ? `const m=globalThis.__startupUpdate;export const app={getVersion:()=>m.current,getPath:()=>m.directory,get isPackaged(){return true}};export const net={fetch:async()=>({ok:true,json:async()=>m.release})};export class BrowserWindow{static getAllWindows(){return []}};export const dialog={showMessageBox:async(...args)=>(m.dialogs?.push(args.at(-1)),{response:m.dialogResponses?.shift() ?? 1}),showErrorBox(){}}`
        : `import {EventEmitter} from 'node:events';const m=globalThis.__startupUpdate;export const autoUpdater=new EventEmitter();autoUpdater.setFeedURL=()=>autoUpdater.removeAllListeners();autoUpdater.checkForUpdates=async()=>({updateInfo:{version:m.release.tag_name.slice(1)}});autoUpdater.downloadUpdate=async()=>{autoUpdater.emit('update-downloaded',{version:m.release.tag_name.slice(1)})};autoUpdater.quitAndInstall=(...args)=>m.installs.push(args);autoUpdater.getOrCreateDownloadHelper=async()=>({clear:async()=>{m.cacheClears=(m.cacheClears??0)+1}});`
    }))
  }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const settledPhases = new Set(['downloaded', 'current', 'error', 'manual', 'available'])

await runSuite(import.meta.url, async (ok, compile) => {
  const shared = await compile('src/shared/app-update.ts')
  const probe = { pending: '0.3.3', downloaded: '0.3.3', current: '0.3.2', automatic: true, approved: true, busy: false, sinceLaunchMs: 5000, waitedMs: shared.STARTUP_INSTALL_AFTER_MS }
  ok(shared.startupInstallDue(probe), '等了三天没等到空闲，启动时安装')
  ok(!shared.startupInstallDue({ ...probe, waitedMs: shared.STARTUP_INSTALL_AFTER_MS - 1 }), '没等满三天，启动时不安装')
  const calm = { hiddenMs: null, awaySeconds: 0, working: false }
  ok(!shared.idleInstallReady(calm), '窗口开着、人也在用电脑，不算空闲')
  ok(shared.idleInstallReady({ ...calm, hiddenMs: shared.IDLE_HIDDEN_MS }) && !shared.idleInstallReady({ ...calm, hiddenMs: shared.IDLE_HIDDEN_MS - 1 }), '窗口收起满五分钟算空闲')
  ok(shared.idleInstallReady({ ...calm, awaySeconds: shared.IDLE_AWAY_SECONDS }) && !shared.idleInstallReady({ ...calm, awaySeconds: shared.IDLE_AWAY_SECONDS - 1 }), '键鼠十分钟没动算空闲')
  ok(!shared.idleInstallReady({ hiddenMs: shared.IDLE_HIDDEN_MS * 9, awaySeconds: shared.IDLE_AWAY_SECONDS * 9, working: true }), '有任务、审批、终端或手机连着时，再久也不算空闲')
  ok(!shared.startupInstallDue({ ...probe, pending: undefined }), '这次运行里才下载完的更新不在中途安装')
  ok(!shared.startupInstallDue({ ...probe, downloaded: '0.3.4' }), '启动时发现更新的版本是新下载，留到退出或下次启动')
  ok(!shared.startupInstallDue({ ...probe, current: '0.3.3' }), '已经是这个版本时不再安装')
  ok(!shared.startupInstallDue({ ...probe, automatic: false }), '关了自动更新不安装')
  ok(!shared.startupInstallDue({ ...probe, approved: false }), '没告诉过用户会自动安装时启动不安装')
  ok(!shared.startupInstallDue({ ...probe, busy: true }), '启动时已有任务在跑不安装')
  ok(!shared.startupInstallDue({ ...probe, sinceLaunchMs: shared.STARTUP_INSTALL_WINDOW_MS + 1 }), '启动很久后才就绪的不算启动安装')
  const tried = { version: '0.3.3', from: '0.3.2', count: 1 }
  ok(shared.installRestartRecord(tried, '0.3.3', '0.3.2')?.count === 1, '同一待装版本、同一起始版本的重启安装记录有效')
  ok(!shared.installRestartRecord(tried, '0.3.4', '0.3.2') && !shared.installRestartRecord(tried, '0.3.3', '0.3.1') && !shared.installRestartRecord({ ...tried, count: 'x' }, '0.3.3', '0.3.2'), '待装版本或当前版本变了、记录损坏时作废')
  ok(!shared.installRestartsExhausted(tried) && shared.installRestartsExhausted({ ...tried, count: shared.MAX_INSTALL_RESTARTS }), '重启安装达到上限才停')
  ok(shared.compareAppVersions('0.19.3-rc.1', '0.19.3') < 0 && shared.compareAppVersions('0.19.3-rc.2', '0.19.3-rc.1') > 0 && shared.compareAppVersions('0.19.10', '0.19.9') > 0 && shared.compareAppVersions('v0.19.3', '0.19.3') === 0, 'compareAppVersions 正确比较 semver 与 prerelease')
  ok(shared.updateKeptReason(['--updated', '--update-kept=busy']) === 'busy' && shared.updateKeptReason(['--update-kept=x']) === undefined && shared.updateKeptReason(['--updated']) === undefined, '只认安装器传来的三种没装上的原因')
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
    let idleNow = false
    const exits = []
    const requestExit = async (source) => { exits.push(source); return true }
    const patchPrefs = async (patch) => writeFile(prefsFile, JSON.stringify({ ...JSON.parse(await readFile(prefsFile, 'utf8')), ...patch }))
    const longAgo = () => Date.now() - shared.STARTUP_INSTALL_AFTER_MS - 1000
    const launch = async (busy = false, extra = {}) => {
      const handlers = new Map()
      const control = mod.registerAppUpdate({ handle: (channel, fn) => handlers.set(channel, fn) }, () => busy, requestExit, backup, { verifyDownload: async () => null, ...extra })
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

    const first = await launch(false, { idle: () => true, idlePollMs: 5 })
    await wait(40)
    const introducing = await first.call('status')
    ok(exits.length === 0 && model.installs.length === 0 && introducing.introducing && !introducing.scheduled && !(await first.control.prepareInstallOnQuit()).install, '没告诉过用户之前，空闲、退出都不自动安装')
    const noted = await prefsWhen((prefs) => prefs.pending === '0.3.3')
    ok(noted.pending === '0.3.3' && noted.pendingSince > 0, '记下已下载待装的版本和开始等待的时间')
    const blockPrefs = async operation => {
      const previous = prefsFile + '.previous'
      await rename(prefsFile, previous)
      await mkdir(prefsFile)
      try { return await operation() } finally {
        await rm(prefsFile, { recursive: true })
        await rename(previous, prefsFile)
      }
    }
    await blockPrefs(async () => {
      const rejected = await first.call('installLater', '0.3.3', true).then(() => false, () => true)
      ok(rejected && !(await first.call('status')).scheduled, '写不进首次自动安装确认时不返回预约成功，也不在内存里放行')
    })
    await first.call('automatic', false)
    await blockPrefs(async () => {
      const rejected = await first.call('automatic', true).then(() => false, () => true)
      const status = await first.call('status')
      ok(rejected && !status.automatic && !status.scheduled, '已有待装版本时，开启自动更新写入失败不产生安装预约')
      ok(!(await first.control.prepareInstallOnQuit()).install && !model.installs.length && !exits.length, '开启失败后退出预检不放行安装')
    })
    await patchPrefs({ automatic: true, autoInstallShown: true })

    {
      const previouslyApproved = await launch()
      await previouslyApproved.call('automatic', false)
      await blockPrefs(async () => {
        const attempts = await Promise.allSettled([
          previouslyApproved.call('automatic', true),
          previouslyApproved.call('automatic', true)
        ])
        ok(attempts.every(result => result.status === 'rejected'), '两次开启都未能落盘')
      })
      const status = await previouslyApproved.call('status')
      const pre = await previouslyApproved.control.prepareInstallOnQuit()
      const disk = JSON.parse(await readFile(prefsFile, 'utf8'))
      ok(!status.automatic && !status.scheduled && !pre.install && !disk.automatic,
        '并发开启均失败，不能从另一个未提交的开启恢复授权',
        JSON.stringify({ automatic: status.automatic, scheduled: status.scheduled, install: pre.install, disk: disk.automatic }))
      await patchPrefs({ automatic: true })
    }

    const recent = await launch()
    ok(exits.length === 0 && (await recent.call('status')).scheduled, '没等满三天，下次启动不安装，只等空闲或退出')
    await patchPrefs({ pendingSince: longAgo() })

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

    // 安装器没换成新版、把旧版重新打开：用户自己点的马上说明原因，自动装的先不打扰
    const argv = process.argv
    // 提示晚 3 秒才弹，先等上面那次停止自动安装的弹完
    await wait(3100)
    const reopened = async (tried) => {
      model.dialogs = []
      await patchPrefs({ installTriedByExe: undefined, installTried: { version: '0.3.3', from: '0.3.2', count: 1, ...tried } })
      process.argv = [...argv, '--updated', '--update-kept=busy']
      try { await launch() } finally { process.argv = argv }
      await wait(3100)
      return model.dialogs
    }
    const asked = await reopened({ manual: true })
    ok(asked.length === 1 && asked[0].title === '新版没装上' && /占用/.test(asked[0].detail) && !/不止一份/.test(asked[0].detail), '自己点的安装没装上时说明原因', JSON.stringify(asked))
    ok((await reopened({})).length === 0, '自动安装第一次没装上先不弹窗，留着再试')
    model.dialogs = undefined
    await patchPrefs({ installTriedByExe: undefined, installTried: undefined })

    exits.splice(0, exits.length, 'startup')
    model.installs = []
    model.current = '0.3.3'
    await launch()
    const cleared = await prefsWhen((prefs) => prefs.pending === undefined && prefs.installTried === undefined)
    ok(model.installs.length === 0 && cleared.pending === undefined && cleared.installTried === undefined, '装好后启动清掉待装与重启尝试记录，不重复安装', `installs=${model.installs.length} prefs=${JSON.stringify(cleared)}`)

    await writeFile(prefsFile, JSON.stringify({ automatic: true, autoInstallShown: true, pending: '0.3.4', pendingSince: longAgo() }))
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
    ok(reenabled.scheduled && exits.length === 1, '重新打开自动更新后重新排队等空闲，不立刻重启')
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

    // 点了「安装并重启」又取消：这次运行里不能变成退出时偷装
    await writeFile(prefsFile, JSON.stringify({ automatic: true, autoInstallShown: true }))
    exits.length = 0
    model.dialogResponses = [1]
    const cancelled = await launch(false, { idle: () => idleNow, idlePollMs: 5 })
    backupFails = true
    await cancelled.call('install', '0.3.4')
    backupFails = false
    ok((await cancelled.call('status')).error && model.dialogResponses.length === 0, '点「现在重启」后备份失败，用户确实点了取消')
    const afterCancel = JSON.parse(await readFile(prefsFile, 'utf8'))
    ok(afterCancel.pending === '0.3.4' && !(await cancelled.call('status')).scheduled, '取消后保留下载，改回提醒用户')
    idleNow = true
    await wait(40)
    idleNow = false
    ok(!exits.length, '取消后这次运行里空闲也不装')
    ok(!(await cancelled.control.prepareInstallOnQuit()).install && !cancelled.control.installAfterShutdown(), '取消重启后正常退出不偷装')
    ok((await launch()).call && !exits.length && !model.installs.length, '下次启动重新等空闲，不立刻安装')

    // 空闲安装
    model.dialogResponses = []
    const idleRun = await launch(false, { idle: () => idleNow, idlePollMs: 5 })
    await wait(40)
    ok(!exits.length, '不空闲时一直等')
    await idleRun.call('hold', true)
    idleNow = true
    await wait(40)
    ok(!exits.length, '界面里有重启会丢的内容时不装')
    const beforeIdle = backups
    await idleRun.call('hold', false)
    for (let i = 0; i < 200 && !exits.length; i++) await wait(10)
    ok(exits.join(',') === 'idle' && backups === beforeIdle + 1, '空闲后先备份，再请求退出一次', JSON.stringify({ exits, backups: backups - beforeIdle }))
    ok((await idleRun.control.prepareInstallOnQuit()).install && backups === beforeIdle + 1 && idleRun.control.installAfterShutdown() && JSON.stringify(model.installs) === '[[true,true]]', '空闲安装复用这份备份，静默安装并重新打开')

    exits.length = 0
    model.installs = []
    await patchPrefs({ installTried: undefined, installTriedByExe: undefined })
    idleNow = true
    const returning = new Map()
    let releaseBackup
    const backControl = mod.registerAppUpdate({ handle: (name, fn) => returning.set(name, fn) }, () => false, requestExit, () => new Promise((finish) => { releaseBackup = finish }), { verifyDownload: async () => null, idle: () => idleNow, idlePollMs: 5 })
    for (let i = 0; i < 200 && !releaseBackup; i++) await wait(10)
    idleNow = false
    releaseBackup({ file: 'b.zip' })
    await wait(40)
    const backStatus = await returning.get('yan:update:status')()
    ok(!exits.length && !backStatus.installing && backStatus.scheduled, '备份期间用户回来，取消这次重启，继续等', JSON.stringify(backStatus))
    releaseBackup = undefined
    idleNow = true
    await wait(40)
    ok(!releaseBackup, '取消后隔一阵再试，不反复备份')
    idleNow = false
    const quitting = backControl.prepareInstallOnQuit()
    releaseBackup({ file: 'b.zip' })
    ok((await quitting).install && backControl.installAfterShutdown() && JSON.stringify(model.installs) === '[[true,false]]', '自动更新开着时，退出就装好，不重新打开')
    await returning.get('yan:update:automatic')(false)
    model.installs = []

    await writeFile(prefsFile, JSON.stringify({ automatic: true, autoInstallShown: true }))
    idleNow = false
    const unbacked = await launch(false, { idle: () => idleNow, idlePollMs: 5 })
    backupFails = true
    ok(!(await unbacked.control.prepareInstallOnQuit()).install && !(await unbacked.call('status')).scheduled, '自动安装时备份失败，不弹窗追问也不安装')
    backupFails = false

    // The explicit manual choice is good for this quit only, not for automatic startup.
    await writeFile(prefsFile, JSON.stringify({ automatic: false }))
    const onQuit = await launch()
    model.dialogResponses = [1]
    await onQuit.call('check')
    await onQuit.call('download', '0.3.4')
    await onQuit.call('automatic', false)
    await blockPrefs(async () => {
      const ready = await onQuit.control.prepareInstallOnQuit()
      ok(!ready.install || !onQuit.control.installAfterShutdown(), '退出时安装计数不能落盘就不启动安装器')
      ok(!model.installs.length, '磁盘故障不调用安装器')
    })
    const manualPrefs = JSON.parse(await readFile(prefsFile, 'utf8'))
    ok(!manualPrefs.approved && !manualPrefs.automatic && !model.dialogResponses.length, '关闭自动更新后手动选「退出时安装」不记成启动续装授权')
    ok((await onQuit.control.prepareInstallOnQuit()).install && onQuit.control.installAfterShutdown() && !onQuit.control.installAfterShutdown(), '手动选「退出时安装」只在清理后执行一次')
    ok(JSON.stringify(model.installs) === '[[true,false]]' && !exits.length, '手动退出安装不重启')
    ok(JSON.parse(readFileSync(prefsFile, 'utf8')).installTried?.count === 1, '调用退出安装器时尝试次数已经落盘')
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

    // 1) 写盘期间 update-downloaded 写入 pending，前一次写盘结束不能覆盖 prefs.pending（lost-pending）
    {
      const fsPromises = (await import('node:fs/promises')).default
      const { syncBuiltinESMExports } = await import('node:module')
      await writeFile(prefsFile, JSON.stringify({ automatic: false }))
      model.current = '0.3.4'
      model.release = { ...model.release, tag_name: 'v0.3.6' }
      const lp = await launch()
      await lp.call('check')
      const origOpen = fsPromises.open
      let phase = 'slow'
      const entered = Promise.withResolvers()
      const gate = Promise.withResolvers()
      fsPromises.open = async (path, ...rest) => {
        if (String(path).startsWith(`${prefsFile}.`)) {
          if (phase === 'slow') {
            phase = 'fail'
            entered.resolve()
            await gate.promise
          } else if (phase === 'fail') {
            throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
          }
        }
        return origOpen(path, ...rest)
      }
      syncBuiltinESMExports()
      try {
        const seen = lp.call('whatsNewSeen', '0.3.4')
        await entered.promise
        await lp.call('download', '0.3.6')
        for (let i = 0; i < 100 && (await lp.call('status')).phase !== 'downloaded'; i++) await wait(5)
        const before = lp.control.pendingVersion()
        gate.resolve()
        await seen
        await wait(30)
        phase = 'ok'
        await lp.call('whatsNewSeen', '0.3.4')
        const after = lp.control.pendingVersion()
        const savedDisk = JSON.parse(await readFile(prefsFile, 'utf8'))
        ok(before === '0.3.6' && after === '0.3.6' && savedDisk.pending === '0.3.6', '并发写盘期间下载完成的 pending 不会被旧草稿覆盖丢失', JSON.stringify({ before, after, savedDisk }))
      } finally {
        gate.resolve()
        fsPromises.open = origOpen
        syncBuiltinESMExports()
      }
    }

    // 2) 启动读盘失败后重读磁盘已有计数：count-recovery (1->2) 与 count-limit (2 不被重置为 1 且触发上限)
    {
      const fsPromises = (await import('node:fs/promises')).default
      const { syncBuiltinESMExports } = await import('node:module')
      for (const initialCount of [1, 2]) {
        await writeFile(prefsFile, JSON.stringify({
          automatic: true,
          autoInstallShown: true,
          pending: '0.3.6',
          installTried: { version: '0.3.6', from: '0.3.4', count: initialCount }
        }))
        model.current = '0.3.4'
        model.release = { ...model.release, tag_name: 'v0.3.6' }
        model.installs = []
        const origReadFile = fsPromises.readFile
        const origOpen = fsPromises.open
        const clears = model.cacheClears ?? 0
        let failFirstRead = true
        let failWrites = true
        fsPromises.readFile = async (path, ...rest) => {
          if (path === prefsFile && failFirstRead) {
            failFirstRead = false
            throw Object.assign(new Error('transient EIO'), { code: 'EIO' })
          }
          return origReadFile(path, ...rest)
        }
        fsPromises.open = async (path, ...rest) => {
          if (failWrites && String(path).startsWith(`${prefsFile}.`)) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
          return origOpen(path, ...rest)
        }
        syncBuiltinESMExports()
        let inst
        try {
          const handlers = new Map()
          const control = mod.registerAppUpdate({ handle: (channel, fn) => handlers.set(channel, fn) }, () => false, requestExit, backup, { verifyDownload: async () => null })
          const call = (name, ...args) => handlers.get(`yan:update:${name}`)(...args)
          for (let i = 0; i < 200 && !['available', 'downloaded', 'error'].includes((await call('status')).phase); i++) await wait(5)
          ok((model.cacheClears ?? 0) === clears, '启动偏好暂不可读不能当成没有待装版本而清理安装包缓存',
            JSON.stringify({ clears: (model.cacheClears ?? 0) - clears, initialCount }))
          inst = { call, control }
          await inst.call('download', '0.3.6')
          for (let i = 0; i < 100 && (await inst.call('status')).phase !== 'downloaded'; i++) await wait(5)
          await inst.call('installLater', '0.3.6', false)
          failWrites = false
        } finally {
          fsPromises.readFile = origReadFile
          fsPromises.open = origOpen
          syncBuiltinESMExports()
        }
        const pre = await inst.control.prepareInstallOnQuit()
        const started = inst.control.installAfterShutdown()
        const disk = JSON.parse(readFileSync(prefsFile, 'utf8'))
        if (initialCount === 1) {
          ok(pre.install && started && disk.installTried?.count === 2, '启动读盘失败恢复后，退出安装计数以磁盘已有 1 次为底加一变为 2', JSON.stringify({ pre, started, disk }))
        } else {
          ok(!pre.install && !started && disk.installTried?.count >= 2, '启动读盘失败恢复后，磁盘已达 2 次上限时不再归零重计也不绕过上限', JSON.stringify({ pre, started, disk }))
        }
      }
    }

    // 3) 安装器同步启动失败时，计数回滚在返回前即已落盘（不等 app.quit 后的异步写）
    {
      await writeFile(prefsFile, JSON.stringify({
        automatic: true,
        autoInstallShown: true,
        pending: '0.3.6',
        installTried: { version: '0.3.6', from: '0.3.4', count: 1 }
      }))
      model.current = '0.3.4'
      model.release = { ...model.release, tag_name: 'v0.3.6' }
      const rb = await launch()
      ok((await rb.control.prepareInstallOnQuit()).install, '退出预检已落盘 count=2')
      ok(JSON.parse(readFileSync(prefsFile, 'utf8')).installTried?.count === 2, '调用安装器前计数为 2')
      const fs = (await import('node:fs/promises')).default
      const { syncBuiltinESMExports } = await import('node:module')
      const rename = fs.rename
      const entered = Promise.withResolvers()
      const release = Promise.withResolvers()
      fs.rename = async (from, to) => {
        if (to === prefsFile) {
          entered.resolve()
          await release.promise
        }
        return rename(from, to)
      }
      syncBuiltinESMExports()
      const seen = rb.call('whatsNewSeen', model.current)
      // 通过给 model.installs.push 注入异常模拟 quitAndInstall 同步抛错
      const realPush = model.installs.push
      model.installs.push = () => { throw new Error('launch failed') }
      try {
        await Promise.race([entered.promise, seen])
        ok(!rb.control.installAfterShutdown(), '安装器启动抛错返回 false')
        ok(JSON.parse(readFileSync(prefsFile, 'utf8')).installTried?.count === 1, '安装器启动失败后计数立即同步回滚落盘为 1', readFileSync(prefsFile, 'utf8'))
      } finally {
        release.resolve()
        fs.rename = rename
        syncBuiltinESMExports()
        model.installs.push = realPush
        await seen
      }
      const final = JSON.parse(await readFile(prefsFile, 'utf8'))
      ok(final.installTried?.count === 1, '迟到的已读偏好不能覆盖安装失败后的同步计数回滚',
        JSON.stringify({ count: final.installTried?.count, seen: final.seenVersion }))
    }

    // 4) 计数写盘期间发生回滚（如退出预检超时取消），回滚结果不被先前的计数写入盖掉
    {
      const fsPromises = (await import('node:fs/promises')).default
      const { syncBuiltinESMExports } = await import('node:module')
      await writeFile(prefsFile, JSON.stringify({
        automatic: true,
        autoInstallShown: true,
        pending: '0.3.6',
        installTried: { version: '0.3.6', from: '0.3.4', count: 1 }
      }))
      model.current = '0.3.4'
      model.release = { ...model.release, tag_name: 'v0.3.6' }
      const cr = await launch()
      const origOpen = fsPromises.open
      const entered = Promise.withResolvers()
      const gate = Promise.withResolvers()
      let holdOnce = true
      fsPromises.open = async (path, ...rest) => {
        if (holdOnce && String(path).startsWith(`${prefsFile}.`)) {
          holdOnce = false
          entered.resolve()
          await gate.promise
        }
        return origOpen(path, ...rest)
      }
      syncBuiltinESMExports()
      try {
        const pre = cr.control.prepareInstallOnQuit()
        await entered.promise
        // 计数写入尚未完成时取消预检（触发 abort 后回滚，以及验证回滚写入落在最后）
        cr.control.cancelInstallPreparation()
        gate.resolve()
        const res = await pre
        await wait(40)
        const afterDisk = JSON.parse(readFileSync(prefsFile, 'utf8'))
        ok(!res.install && afterDisk.installTried?.count === 1, '计数写盘期间取消预检，回滚计数不被覆盖，磁盘保持 1', JSON.stringify({ res, afterDisk }))
      } finally {
        gate.resolve()
        fsPromises.open = origOpen
        syncBuiltinESMExports()
      }
    }
  } finally {
    delete globalThis.__startupUpdate
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})
