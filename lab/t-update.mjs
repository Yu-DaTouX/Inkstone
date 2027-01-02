// 旧版装好、用过一阵 → 从假 GitHub 发现新版 → 下载、验签、备份、安装、重开 → 核对
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { startFakeModel } from '../debug/lib/fake-model.mjs'
import * as L from './lib.mjs'
const { check, note, log, sleep } = L
const FROM = process.env.LAB_FROM; const TO = process.env.LAB_TO; const MODE = process.env.LAB_MODE || 'button'
const folder = (v) => join(process.env.LAB_PKG, v)
const setupOf = (v) => join(folder(v), `Inkstone-${v}-win-1-setup.exe`)
const fake = await startFakeModel(); const project = 'D:\\实测 项目'
const custom = process.env.LAB_DIR
const r = await L.runExe(setupOf(FROM), ['/S', ...(process.env.LAB_ALLUSERS ? ['/allusers'] : []), ...(custom ? [`/D=${custom}`] : [])])
check(r.code === 0, `装旧版 ${FROM}`, r)
const before = L.installInfo(); note('安装记录', before); const dir = before[0].Location
L.trustTestKey(dir)
L.seedUser(fake.port, project)
const gh = await L.fakeGithub()
await gh.publish(FROM, folder(FROM))
if (process.env.LAB_MBPS) gh.fault.mbps = Number(process.env.LAB_MBPS)
let app = await L.startApp(join(dir, L.EXE))
check(app.ready, '旧版能打开')
await L.skipGuide(app)
await L.chat(app, '更新前的第一句话'); await L.waitFor('回复', () => L.sessionFiles().some((f) => /"role":"assistant"/.test(readFileSync(f, 'utf8'))), 60_000)
await app.ui.ev(`window.yan.patchSettings({ theme: 'dark' })`).catch((e) => log(String(e)))
const s1 = await L.status(app); check(s1.current === FROM && s1.phase === 'current', '没有新版时显示已是最新', s1)
await sleep(Math.max(0, 13_000 - (Date.now() - app.started)))
await L.quit(app)
const userFiles = async () => { const out = {}; for (const f of [...L.sessionFiles(), join(L.INK, 'pi-agent', 'models.json')]) out[f] = await L.sha(f); return out }
const dataBefore = await userFiles(); note('更新前的用户文件', Object.keys(dataBefore).length)
mkdirSync(join(L.INK, 'yan'), { recursive: true }); writeFileSync(join(L.INK, 'yan', 'lab-marker.txt'), '用户自己的文件')
if (MODE === 'quit' || MODE === 'button' || MODE === 'idle') await gh.publish(TO, folder(TO))
gh.resetCount()
app = await L.startApp(join(dir, L.EXE))
const got = await L.waitPhase(app, ['downloaded', 'error'], 300_000)
note('下载用时（从打开算，毫秒）', Date.now() - app.started)
check(got.phase === 'downloaded' && got.latest === TO, '自己发现、下载并验签通过', got)
const size = statSync(setupOf(TO)).size
note('下载量', { bytes: gh.bytes, size, percent: +(gh.bytes / size * 100).toFixed(1), requests: gh.hits.filter((h) => h[0].startsWith('release-assets')).length })
await app.ui.shot('新版已下载')
if (got.phase !== 'downloaded') { L.dump('下载没成', dir); note('更新日志', L.updateLog().slice(-30)); gh.restore(); L.finish() }
let marks
if (MODE === 'button') {
  const out = await app.ui.ev(`window.yan.appUpdate.install(${JSON.stringify(TO)})`); check(out?.ok, '点「重启安装」被接受', out)
  marks = await L.watchInstall(app, dir)
} else if (MODE === 'quit') {
  const s = await app.ui.ev(`window.yan.appUpdate.installLater(${JSON.stringify(TO)}, true)`); check(s?.scheduled, '提醒过以后，退出时自动装', s)
  await app.ui.ev('void window.yan.win.requestExit(); true').catch(() => {})
  marks = await L.watchInstall(app, dir, { relaunch: false }); await sleep(3000)
  check(!L.mainProcess(L.appProcesses(dir)), '退出时安装，装完不自己重开')
} else if (MODE === 'idle') {
  await app.ui.ev(`window.yan.appUpdate.installLater(${JSON.stringify(TO)}, true)`)
  await app.ui.ev('window.yan.win.minimize(); true'); log('收起窗口，等它觉得空闲（5 分钟以上）')
  marks = await L.watchInstall(app, dir, { ms: 15 * 60_000 })
}
note('安装时间线（毫秒）', marks)
check(!marks.timeout, '安装走完')
L.screenshot('更新后-桌面')
const after = L.installInfo(); check(after.length === 1 && after[0].Version === TO, '安装记录变成新版', after)
check(after[0]?.Location === dir, '还装在原来的目录', after[0]?.Location)
const tree = await L.compareTree(dir, L.referenceTree(setupOf(TO), TO)); check(!tree.missingCount && !tree.extraCount && !tree.changedCount, '更新后的文件和新安装包逐个一致', tree)
check(!existsSync(join(dir, '.yan-new')), '没留下暂存夹')
if (marks.newPid) {
  check(/--updated/.test(marks.cmd), '安装器带 --updated 重开', marks.cmd)
  const shown = await L.waitFor('新窗口', () => L.windows().some((w) => w.Id === marks.newPid) || /relaunched-by-installer/.test(L.appLogs()), 60_000, 1000); check(shown, '新砚自己打开了', L.windows())
  await sleep(8000); L.screenshot('新砚打开后'); const list = L.appProcesses(dir); check(L.piProcesses(list).length > 0, '新砚的 pi 子进程在跑', list.length)
  if (MODE !== 'idle') check(L.windows().some((w) => w.Id === marks.newPid), '新砚的窗口看得见', L.windows())
  await sleep(6000)
  check(await L.closeByWindow(marks.newPid), '点关闭能正常退出'); 
}
note('更新日志', L.updateLog().slice(-40))
app = await L.startApp(join(dir, L.EXE))
const s2 = await L.status(app); check(s2.current === TO, '打开的是新版', s2)
await L.waitPhase(app, ['current', 'error'], 30_000); check((await L.status(app)).phase === 'current', '新版检查后显示已是最新', await L.status(app))
const dataAfter = await userFiles(); const lost = Object.keys(dataBefore).filter((k) => dataBefore[k] !== dataAfter[k]); check(!lost.length, '会话和模型配置逐字节没变', lost)
check(readFileSync(join(L.INK, 'yan', 'lab-marker.txt'), 'utf8') === '用户自己的文件', '数据夹里的其他文件还在')
const settings = await app.ui.ev('window.yan.getSettings()'); check(settings.theme === 'dark' && settings.cwd === project, '设置还在', { theme: settings.theme, cwd: settings.cwd })
note('新功能提示', await app.ui.ev('window.yan.appUpdate.whatsNew()').catch(String))
const backups = join(L.INK, 'auto-backups'); note('更新前的备份', existsSync(backups) ? readdirSync(backups).map((n) => [n, L.fileList(join(backups, n)).size]) : '没有'); check(existsSync(backups) && readdirSync(backups).length > 0, '更新前做了备份')
await L.chat(app, '更新后的一句话'); check(await L.waitFor('回复', () => L.sessionFiles().some((f) => /更新后的一句话/.test(readFileSync(f, 'utf8'))), 60_000), '新版能接着聊')
await app.ui.shot('更新后'); await sleep(13_000)
const cacheRoot = join(L.USER_DATA, 'main-compile-cache'); note('编译缓存目录', existsSync(cacheRoot) ? readdirSync(cacheRoot) : '没有'); if (existsSync(cacheRoot)) check(readdirSync(cacheRoot).length === 1, '旧版本的编译缓存清掉了', readdirSync(cacheRoot))
note('更新缓存夹', readdirSync(L.CACHE, { recursive: true }))
await L.quit(app)
note('报错', L.appLogs().split('\n').filter((l) => /\berror\b|错误|失败/i.test(l)).slice(-20))
gh.restore(); L.finish()
