import './lib/test-isolate.mjs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  await runAppUpdateTests(ok, compile)
})

export async function runAppUpdateTests(ok, compile) {
  const directory = await mkdtemp(join(tmpdir(), 'inkstone-update-test-'))
  const model = { directory, packaged: false, release: { tag_name: 'v0.3.0', assets: [], html_url: 'https://github.com/Yu-DaTouX/Inkstone/releases/tag/v0.3.0' }, calls: 0, installs: [], dialogResponse: 1 }
  globalThis.__inkstoneUpdateTest = model
  try {
    const { build } = await import('esbuild')
    await build({ entryPoints: ['src/main/app-update.ts'], outfile: 'out/test/app-update.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent', plugins: [{ name: 'updater-test-host', setup(builder) {
      builder.onResolve({ filter: /^(electron|electron-updater)$/ }, ({ path }) => ({ path, namespace: 'update-host' }))
      builder.onLoad({ filter: /.*/, namespace: 'update-host' }, ({ path }) => ({ contents: path === 'electron' ? `const m=globalThis.__inkstoneUpdateTest;export const app={getVersion:()=> '0.3.2',getPath:()=>m.directory,get isPackaged(){return m.packaged}};export const net={fetch:async(url,init)=>{m.calls++;await new Promise(r=>setTimeout(r,10));if(m.fetch)return m.fetch(String(url),init);return {ok:true,json:async()=>m.release}}};export class BrowserWindow{static getAllWindows(){return m.focused?[{isDestroyed:()=>false,isFocused:()=>true}]:[]}};export const dialog={showMessageBox:async()=>({response:await m.dialogResponse}),showErrorBox(){}}` : `import {EventEmitter} from 'node:events';const m=globalThis.__inkstoneUpdateTest;export const autoUpdater=new EventEmitter();autoUpdater.setFeedURL=()=>{};autoUpdater.checkForUpdates=async()=>{if(m.feedFails)throw new Error('no latest.yml');return {updateInfo:{version:m.feedVersion ?? m.release.tag_name.slice(1)}}};autoUpdater.downloadUpdate=async()=>{m.downloads=(m.downloads??0)+1;autoUpdater.emit('download-progress',{percent:50});autoUpdater.emit('update-downloaded',{version:m.missingVersion?undefined:m.downloadVersion??m.release.tag_name.slice(1)})};autoUpdater.quitAndInstall=(...args)=>{m.installs.push(args);if(m.installFails)autoUpdater.emit('error',new Error('installer unavailable'))};globalThis.__inkstoneTestUpdater=autoUpdater;` }))
    } }] })
    const { registerAppUpdate, registerReadonlyAppUpdate } = await import('../out/test/app-update.mjs')
    const readonlyHandlers = new Map()
    const callsBeforeReadonly = model.calls
    registerReadonlyAppUpdate({ handle: (channel, fn) => readonlyHandlers.set(channel, fn) })
    const readonlyStatus = await readonlyHandlers.get('yan:update:status')()
    const readonlyCheck = await readonlyHandlers.get('yan:update:check')()
    const readonlyInstall = await readonlyHandlers.get('yan:update:install')()
    ok(readonlyStatus.automatic === false && readonlyCheck.phase === 'idle' && readonlyInstall.ok === false && model.calls === callsBeforeReadonly, '只读恢复窗口禁用更新检查与安装且不发起网络请求')

    const fixturePrefs = join(directory, 'update-preferences.json')
    const fixture = () => {
      const ipc = new Map()
      registerAppUpdate({ handle: (channel, fn) => ipc.set(channel, fn) }, () => false, async () => false, async () => null)
      return (name, ...args) => ipc.get('yan:update:' + name)(...args)
    }
    for (const raw of ['null', '[]', '{"pending":1}', '{"automatic":"false"}', '\0'.repeat(32), '', '{"pending":']) {
      await writeFile(fixturePrefs, raw)
      const call = fixture()
      await call('status')
      await call('automatic', false)
      const names = (await readdir(directory)).filter(name => name.startsWith('update-preferences.json.corrupt-'))
      ok((await Promise.all(names.map(name => readFile(join(directory, name), 'utf8')))).includes(raw), '更新偏好损坏时仍可启动，写入前留存原件')
    }
    await rm(fixturePrefs)
    await mkdir(fixturePrefs)
    const blocked = fixture()
    await blocked('status')
    ok(await blocked('automatic', true).then(() => false, () => true), '更新偏好读取故障不能当作空文件写回')
    ok(!(await blocked('status')).automatic, '开启失败后不能在内存中授权自动更新')
    await rm(fixturePrefs, { recursive: true })

    const handlers = new Map(); let busy = false
    const exits = []
    const backups = []
    const verified = []
    const signals = []
    let backupFails = false
    const control = registerAppUpdate({ handle: (channel, fn) => handlers.set(channel, fn) }, () => busy, async (source) => {
      exits.push(source)
      return true
    }, async (interactive, signal) => {
      backups.push(interactive)
      signals.push(signal)
      if (backupFails) throw new Error('disk full')
      return { path: 'fixture-backup' }
    }, { verifyDownload: async ({ version }) => { verified.push(version); return null } })
    const run = (name, ...args) => handlers.get(`yan:update:${name}`)(...args)
    await new Promise((resolve) => setTimeout(resolve, 30))
    ok(globalThis.__inkstoneTestUpdater.autoDownload === false && globalThis.__inkstoneTestUpdater.autoInstallOnAppQuit === false, '开发版不会退出时自行安装')
    await run('automatic', false)
    ok((await run('check')).phase === 'current', '公开版本较旧时不降级')
    const before = model.calls; await Promise.all([run('check'), run('check')])
    ok(model.calls === before + 1, '重复检查合并为一笔请求')
    model.release = { ...model.release, tag_name: 'v0.3.3' }; model.packaged = true
    ok((await run('check')).phase === 'manual', '缺少 latest.yml 的发布提供手动安装')
    const tagPage = 'https://github.com/Yu-DaTouX/Inkstone/releases/tag/v0.3.3'
    const fetched = []
    model.fetch = (url, init) => {
      fetched.push(`${init?.method ?? 'GET'} ${url}`)
      return url.startsWith('https://api.github.com/') ? { ok: false, status: 403 } : { ok: true, status: 200, url: tagPage }
    }
    const limited = await run('check')
    ok(limited.phase === 'available' && limited.latest === '0.3.3' && limited.releaseUrl === tagPage && fetched.at(-1) === 'HEAD https://github.com/Yu-DaTouX/Inkstone/releases/latest', 'GitHub API 限流 403 时改从网页跳转读取最新版本', JSON.stringify({ limited, fetched }))
    model.feedFails = true
    ok((await run('check')).phase === 'manual', '限流回退时更新元数据取不到就提供手动安装')
    model.feedFails = false
    model.fetch = (url) => url.startsWith('https://api.github.com/') ? { ok: false, status: 500 } : { ok: true, status: 200, url: tagPage }
    const failed = await run('check')
    ok(failed.phase === 'error' && failed.errorDetail === 'GitHub HTTP 500' && /GitHub 暂时出错/.test(failed.error), '非限流错误照常报错（人话放 error，原文放 errorDetail），不走网页回退', JSON.stringify(failed))
    model.fetch = undefined
    model.release.assets = [{ name: 'latest.yml' }]
    model.focused = true
    model.release.tag_name = 'v0.3.5'
    model.feedVersion = '0.3.4'
    await run('automatic', true)
    const mismatch = await run('check')
    await run('download', '0.3.5')
    ok(mismatch.phase === 'error' && mismatch.failedStage === 'check' && !model.downloads && !verified.length, '发布页与更新源不同步，自动和手动均不下载', JSON.stringify(mismatch))
    ok(!(await run('installLater', '0.3.5', true)).scheduled && !control.pendingVersion() && !(await control.prepareInstallOnQuit()).install, '不同步时不预约、不产生待装版本')
    model.feedVersion = '0.3.5+different'
    ok((await run('check')).phase === 'error' && !model.downloads, '构建号不同也不是同一版')
    delete model.feedVersion
    model.downloadVersion = '0.3.4'
    await run('check')
    const unexpected = await run('status')
    ok(unexpected.phase === 'error' && !control.pendingVersion() && !verified.length && !(await run('install', '0.3.5')).ok, '下载回调版本不符，拒绝当成展示版本校验或安装')
    model.missingVersion = true
    await run('check')
    ok((await run('status')).phase === 'error' && !verified.length, '回调缺版本时不借用界面版本')
    delete model.missingVersion
    delete model.downloadVersion
    await run('automatic', false)
    model.release.tag_name = 'v0.3.3'
    model.focused = false
    ok((await run('check')).phase === 'available', '安装版和更新元数据齐备时允许下载')
    ok((await run('install', '0.3.3')).ok === false, '未下载完成时拒绝安装')
    const beforeStale = model.downloads
    await run('download', '0.3.5')
    await run('download')
    ok(model.downloads === beforeStale, '旧下载提示或无版本请求不改下当前版本')
    await run('download', '0.3.3')
    ok((await run('status')).phase === 'downloaded', '下载完成进入待重启状态')
    busy = true
    ok((await run('install', '0.3.3')).ok === false && model.installs.length === 0, '运行任务时拒绝重启安装')
    ok(JSON.parse(await readFile(join(directory, 'update-preferences.json'), 'utf8')).automatic === false, '启动检查偏好写入独立用户目录')
    const prefsFile = join(directory, 'update-preferences.json')
    const current = (await run('status')).current
    ok((await run('whatsNew')) === null && JSON.parse(await readFile(prefsFile, 'utf8')).seenVersion === current, '第一次运行只记下版本，不弹更新说明')
    ok((await run('whatsNew')) === null, '同一版本不重复弹')
    await writeFile(prefsFile, JSON.stringify({ automatic: false, seenVersion: '0.0.1', notes: { version: current, text: '## 新增' } }))
    const shown = await run('whatsNew')
    ok(shown?.version === current && shown?.notes === '## 新增', '升级后第一次启动返回这个版本的更新说明')
    ok((await run('whatsNew'))?.version === current, '没点知道了之前下次还会弹')
    await run('whatsNewSeen', '9.9.9')
    ok((await run('whatsNew'))?.version === current, '别的版本号不能标记已读')
    await run('whatsNewSeen', current)
    ok((await run('whatsNew')) === null && JSON.parse(await readFile(prefsFile, 'utf8')).notes === undefined, '看过后不再弹，并清掉暂存内容')
    await writeFile(prefsFile, JSON.stringify({ automatic: true, seenVersion: '0.0.1' }))
    ok((await run('whatsNew')) === null, '取不到更新说明时不弹空窗口')
    await writeFile(prefsFile, JSON.stringify({ automatic: true, seenVersion: '0.0.1' }))
    model.fetch = () => ({ ok: false, status: 403 })
    ok((await run('whatsNew')) === null && JSON.parse(await readFile(prefsFile, 'utf8')).seenVersion === '0.0.1', '更新说明被限流时不标记已读，下次启动再取')
    model.fetch = undefined
    ok((await readdir(directory)).every((name) => !name.endsWith('.tmp') && name !== 'update-preferences.json.tmp'), '偏好写入走原子写，不留固定名 .tmp 临时文件', (await readdir(directory)).join(','))

    busy = false
    ok((await control.prepareInstallOnQuit()).install && backups.length === 1, '关闭自动更新时手动选过「退出时安装」，普通退出仍备份并授权')
    control.cancelInstallPreparation()
    const enabled = await run('automatic', true)
    ok(enabled.scheduled && enabled.scheduledOnQuit, '打开自动更新也不扩大已确认的手动退出预约')
    backupFails = true
    ok(!(await control.prepareInstallOnQuit()).install && !control.installAfterShutdown(), '普通退出备份失败后可取消安装')
    ok(!(await control.prepareInstallOnQuit()).install, '明确取消退出安装后，不再沿用原先授权')
    await run('automatic', false)
    await run('installLater', '0.3.3', false)
    model.dialogResponse = 0
    const unbacked = await control.prepareInstallOnQuit()
    ok(unbacked.install && unbacked.reason === 'accepted-without-backup', '普通退出备份失败后可明确接受无备份安装')
    control.cancelInstallPreparation()
    ok(!control.installAfterShutdown() && model.installs.length === 0, '取消已准备的安装不会启动安装器')
    backupFails = false
    const updater = globalThis.__inkstoneTestUpdater
    const ordinary = await control.prepareInstallOnQuit()
    ok(ordinary.install && updater.autoInstallOnAppQuit === false && model.installs.length === 0 && signals.at(-1) instanceof AbortSignal, '普通退出预检只授权，不开启自动退出安装，也不提前启动安装器，并透传 AbortSignal')
    ok(control.installAfterShutdown() && !control.installAfterShutdown() && JSON.stringify(model.installs) === '[[true,false]]', '普通退出显式静默安装一次，不自动重启')

    await run('automatic', false)
    backupFails = true
    model.dialogResponse = 1
    ok(!(await run('install', '0.3.3')).ok && exits.length === 0, '手动备份失败后取消，保持应用打开')
    backupFails = false
    const manual = await run('install', '0.3.3')
    busy = true
    await new Promise((resolve) => setTimeout(resolve, 320))
    ok(manual.ok && exits.length === 0, '手动安装在备份后再次发现忙碌，不请求退出')
    busy = false
    ok((await run('install', '0.3.3')).ok, '忙碌取消后可以重试手动安装')
    // requestRestart waits for the preferences file to flush after the 300 ms timer.
    const exitDeadline = Date.now() + 10_000
    while (!exits.length && Date.now() < exitDeadline) await new Promise((resolve) => setTimeout(resolve, 10))
    ok(exits.join(',') === 'manual' && model.installs.length === 1 && backups.at(-1) === true, '手动安装保留交互备份，只请求退出，不启动安装器')
    const backupCount = backups.length
    ok((await control.prepareInstallOnQuit()).install && backups.length === backupCount, '手动安装即使关闭自动更新也可获授权，复用刚完成的备份')
    model.installFails = true
    ok(!control.installAfterShutdown() && !control.installAfterShutdown() && JSON.stringify(model.installs) === '[[true,false],[true,true]]', '手动安装要求重启；同步启动失败时只尝试一次，并允许正常退出')

    // Download failure sets failedStage='download', prefers autoUpdater.netSession.fetch, and allows retry
    model.installFails = false
    model.packaged = true
    model.release = { tag_name: 'v0.3.4', assets: [{ name: 'latest.yml' }], html_url: 'https://github.com/Yu-DaTouX/Inkstone/releases/tag/v0.3.4' }
    updater.removeAllListeners()
    const origDownload = updater.downloadUpdate
    const retryHandlers = new Map()
    let retryBackups = 0
    const retryControl = registerAppUpdate({ handle: (channel, fn) => retryHandlers.set(channel, fn) }, () => false, async () => false, async () => { retryBackups++; return { path: 'fixture-backup' } }, { verifyDownload: async ({ version }) => { verified.push(version); return null } })
    const retry = (name, ...args) => retryHandlers.get(`yan:update:${name}`)(...args)
    await retryHandlers.get('yan:update:automatic')(false)
    const launchChecked = model.calls
    await new Promise((resolve) => setTimeout(resolve, 80))
    const launchStatus = await retryHandlers.get('yan:update:status')()
    ok(launchStatus.phase === 'available' && launchStatus.latest === '0.3.4' && model.calls > launchChecked - 1, '关掉自动更新也会在启动时检查新版本，只是不自动下载', JSON.stringify(launchStatus))
    let sessionFetched = 0
    updater.netSession = {
      fetch: async () => {
        sessionFetched += 1
        return { ok: true, json: async () => model.release }
      }
    }
    const checkedViaSession = await retryHandlers.get('yan:update:check')()
    ok(checkedViaSession.phase === 'available' && sessionFetched === 1, '优先复用 electron-updater 独立会话发起更新检查以兼容系统代理', JSON.stringify({ checkedViaSession, sessionFetched }))
    delete updater.netSession
    const interrupted = Promise.withResolvers()
    updater.downloadUpdate = async () => {
      updater.emit('error', new Error('interrupted'))
      interrupted.resolve()
    }
    await retry('download', '0.3.4')
    await interrupted.promise
    updater.emit('update-downloaded', { version: '0.3.4' })
    const late = await retry('status')
    ok(late.phase === 'error' && !retryControl.pendingVersion() && !(await retry('install', '0.3.4')).ok,
      '下载中断后同版本的迟到完成事件不能复活安装')
    await retry('check')
    updater.downloadUpdate = async () => { throw new Error('network reset') }
    await retryHandlers.get('yan:update:download')('0.3.4')
    await new Promise((resolve) => setTimeout(resolve, 20))
    const dlErr = await retryHandlers.get('yan:update:status')()
    ok(dlErr.phase === 'error' && dlErr.failedStage === 'download' && dlErr.errorDetail.includes('network reset'), '下载失败标记 failedStage=download', JSON.stringify(dlErr))
    let answerOldDialog
    model.dialogResponse = new Promise((resolve) => { answerOldDialog = resolve })
    updater.downloadUpdate = origDownload
    await retryHandlers.get('yan:update:download')('0.3.4')
    await new Promise((resolve) => setTimeout(resolve, 20))
    const dlRetry = await retryHandlers.get('yan:update:status')()
    ok(dlRetry.phase === 'downloaded' && dlRetry.failedStage === undefined, '下载失败后可直接点重试下载并恢复为 downloaded', JSON.stringify(dlRetry))
    model.focused = true
    await retry('automatic', true)
    model.release.tag_name = 'v0.3.6'
    model.feedVersion = '0.3.5'
    const recheck = await retry('check')
    ok(recheck.phase === 'downloaded' && recheck.latest === '0.3.4' && retryControl.pendingVersion() === '0.3.4' && verified.at(-1) === '0.3.4', '待装时遇到源差异，不用未对齐的新版本替换已校验版本')
    const origCheck = updater.checkForUpdates
    updater.checkForUpdates = async () => { const error = new Error('feed unreachable'); updater.emit('error', error); throw error }
    const feedDown = await retry('check')
    updater.checkForUpdates = origCheck
    ok(feedDown.phase === 'downloaded' && !feedDown.error && retryControl.pendingVersion() === '0.3.4', '待装时复查更新源失败，保持待装，不变成安装失败', JSON.stringify(feedDown))
    delete model.feedVersion
    await retry('check')
    answerOldDialog(1)
    model.dialogResponse = 2
    await retry('automatic', true)
    const latest = await retry('status')
    const saved = JSON.parse(await readFile(prefsFile, 'utf8'))
    ok(latest.phase === 'downloaded' && latest.latest === '0.3.6' && latest.scheduled && !latest.scheduledOnQuit && saved.pending === latest.latest && verified.at(-1) === latest.latest, '旧系统确认框晚到不给新版记手动预约，提示、校验和待装版本一致')
    await retry('automatic', false)
    ok(!(await retry('installLater', '0.3.4', false)).scheduled && !(await retry('installLater', '0.3.6', true)).scheduled && !(await retry('installLater')).scheduled, '旧提示、错误预约模式、缺版本均不能预约')
    await retry('automatic', true)
    const { buildAttentionMenu } = await compile('src/main/attention/tray-menu.ts')
    let trayClick
    const menu = buildAttentionMenu({ zh: true, summary: { attentionCount: 0 }, statuses: [], callbacks: {
      pendingUpdate: () => '0.3.4', installUpdate: (version) => { trayClick = retryControl.installFromTray(version) }
    } })
    menu.find((item) => item.label?.includes('0.3.4')).click()
    await trayClick
    ok(trayClick && !(await retry('install', '0.3.4')).ok && !(await retry('install')).ok && retryBackups === 0, '旧托盘菜单、旧安装提示和无版本请求都不发起新版安装')
    const { updateNoticePhase, manualUpdateStatus, watchAppUpdates } = await compile('src/renderer/src/features/update/update-watch.ts')
    const savedWindow = globalThis.window
    try {
      globalThis.window = { yan: { appUpdate: { status: async () => ({ phase: 'manual', latest: '0.3.6', downloadUrl: 'new' }) } } }
      ok(await manualUpdateStatus('0.3.4').then(() => false, () => true) && await manualUpdateStatus('0.3.6', 'old').then(() => false, () => true), '旧便携版提示不打开新版本或被替换的下载地址')
    } finally {
      if (savedWindow === undefined) delete globalThis.window
      else globalThis.window = savedWindow
    }
    const savedDocument = globalThis.document
    try {
      let focused = false
      const told = []
      const accepted = []
      globalThis.window = Object.assign(new EventTarget(), { setTimeout, clearTimeout, yan: { appUpdate: { status: async () => ({ phase: 'downloaded', latest: '0.3.6', introducing: accepted.length === 0 }), installLater: async (...args) => { accepted.push(args) } } } })
      globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => focused })
      const stop = watchAppUpdates((phase) => told.push(phase))
      await new Promise((resolve) => setTimeout(resolve, 20))
      const unseen = told.length + accepted.length
      focused = true
      globalThis.window.dispatchEvent(new Event('focus'))
      await new Promise((resolve) => setTimeout(resolve, 20))
      globalThis.window.dispatchEvent(new Event('focus'))
      await new Promise((resolve) => setTimeout(resolve, 20))
      stop()
      ok(unseen === 0 && told.join() === 'introducing' && JSON.stringify(accepted) === '[["0.3.6",true]]', '窗口没被看到时不告知；一获得焦点就告知一次并开始自动安装', JSON.stringify({ unseen, told, accepted }))
    } finally {
      if (savedWindow === undefined) delete globalThis.window
      else globalThis.window = savedWindow
      if (savedDocument === undefined) delete globalThis.document
      else globalThis.document = savedDocument
    }
    const booked = await retry('installLater', '0.3.6', true)
    ok(updateNoticePhase(mismatch) === null && updateNoticePhase({ ...latest, scheduled: false }) === 'downloaded' && updateNoticePhase({ ...latest, scheduled: false, introducing: true }) === 'introducing' && updateNoticePhase(booked) === null, '前台仅提醒可操作的版本，会自动装的不再催，第一次自动安装前先告知')
    ok(booked.scheduled && (await retry('check')).scheduled && (await retryControl.prepareInstallOnQuit()).install, '前台预约、检查与退出预检采用同一资格')
    const disabled = await retry('automatic', false)
    const cancelledPrefs = JSON.parse(await readFile(prefsFile, 'utf8'))
    ok(!disabled.scheduled && !(await retry('status')).scheduled && !cancelledPrefs.approved && !retryControl.installAfterShutdown() && !(await retryControl.prepareInstallOnQuit()).install, '关自动更新立即撤销预约、持久授权与已通过的预检')
    ok((await retry('automatic', true)).scheduled && !retryControl.installAfterShutdown(), '重新打开自动更新重新排队，但不复活已取消的预检')
    await retry('automatic', false)
    ok((await retry('installLater', '0.3.6', false)).scheduledOnQuit && (await retryControl.prepareInstallOnQuit()).install, '关自动更新后可重新手动授权本次退出安装')
    updater.emit('update-downloaded', { version: '0.3.7' })
    ok(!retryControl.installAfterShutdown() && !retryControl.pendingVersion(), '预检后出现意外版本的下载回调不放行安装')
  } finally {
    delete globalThis.__inkstoneUpdateTest; delete globalThis.__inkstoneTestUpdater
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
  }
}
