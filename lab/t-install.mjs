// 全新安装 → 打开 → 聊一句 → 连开两次看编译缓存 → 重装覆盖 → 卸载；便携版另起
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { startFakeModel } from '../debug/lib/fake-model.mjs'
import * as L from './lib.mjs'
const { check, note, log, sleep } = L
const V = process.env.LAB_B; const pkg = join(process.env.LAB_PKG, V)
const setup = join(pkg, `Inkstone-${V}-win-1-setup.exe`); const portable = join(pkg, `Inkstone-${V}-win-2-portable.exe`)
const fake = await startFakeModel()
const project = 'D:\\实测 项目'
note('系统', L.ps('(Get-CimInstance Win32_OperatingSystem).Caption; (Get-CimInstance Win32_Processor).Name; (Get-MpComputerStatus).RealTimeProtectionEnabled; (Get-Process explorer -ErrorAction SilentlyContinue).Count; (Get-Culture).Name'))
const custom = process.env.LAB_DIR
const r = await L.runExe(setup, ['/S', ...(custom ? [`/D=${custom}`] : []), ...(process.env.LAB_ALLUSERS ? [] : [])])
check(r.code === 0, '静默安装退出码 0', r)
const info = L.installInfo(); note('安装记录', info)
const dir = info[0]?.Location
check(dir && existsSync(join(dir, L.EXE)), '程序在安装目录', dir)
if (custom) check(dir?.toLowerCase() === custom.toLowerCase(), '装在指定的目录', { dir, custom })
check(info[0]?.Version === V, '控制面板里的版本号', info[0]?.Version)
const ref = L.referenceTree(setup, V)
const tree = await L.compareTree(dir, ref)
check(!tree.missingCount && !tree.extraCount && !tree.changedCount, '装好的文件和安装包里逐个一致', tree)
check(!existsSync(join(dir, '.yan-new')), '没留下暂存夹')
note('快捷方式', L.ps(`Get-ChildItem "$env:USERPROFILE\\Desktop","$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs" -Filter *.lnk -Recurse | ? { $_.Name -like '*砚*' } | % { $s=(New-Object -ComObject WScript.Shell).CreateShortcut($_.FullName); "$($_.FullName) -> $($s.TargetPath)" }`))
check(existsSync(join(L.CACHE, 'installer.exe')), '安装包留了一份给下次分段更新用')

L.seedUser(fake.port, project)
let app = await L.startApp(join(dir, L.EXE))
check(app.composer && app.ready, '第一次打开：窗口出来，pi 就绪', { page: app.pageMs, composer: app.composerMs, ready: app.readyMs })
await app.ui.shot('首次打开-界面'); L.screenshot('首次打开-桌面')
const procs = L.appProcesses(dir)
check(L.piProcesses(procs).length > 0, 'pi 子进程在跑，来自安装目录', L.piProcesses(procs).map((p) => p.CommandLine.slice(0, 200)))
note('pi', await app.ui.ev('window.yan.piInfo()'))
note('窗口', L.windows())
await L.skipGuide(app)
await L.chat(app, '你好，帮我看看这个项目')
const replied = await L.waitFor('回复写进会话', () => L.sessionFiles().some((f) => /"role":"assistant"/.test(readFileSync(f, 'utf8'))), 60_000)
check(replied, '发一句话，pi 收到模型回复并存进会话', { requests: fake.requests.length, files: L.sessionFiles() })
await app.ui.shot('聊过一句')
const cacheRoot = join(L.USER_DATA, 'main-compile-cache')
await sleep(Math.max(0, 14_000 - (Date.now() - app.started)))
const cacheFiles = () => existsSync(cacheRoot) ? readdirSync(cacheRoot).map((n) => [n, [...L.fileList(join(cacheRoot, n)).values()].reduce((s, p) => s + statSync(p).size, 0)]) : null
const c1 = cacheFiles(); check(c1?.length === 1 && c1[0][1] > 1e6, '编译缓存写出来了', c1)
check(app.ui.errors.length === 0, '界面没有未捕获的报错', app.ui.errors.slice(0, 3))
check((await L.quit(app))?.code === 0, '正常退出', app.exit)
await sleep(1500)
check(L.appProcesses(dir).length === 0, '退出后没有残留进程', L.appProcesses(dir).map((p) => p.CommandLine))
const times = { 带缓存: [], 删缓存: [] }
for (let i = 0; i < 4; i++) for (const kind of ['带缓存', '删缓存']) {
  if (kind === '删缓存') rmSync(cacheRoot, { recursive: true, force: true })
  app = await L.startApp(join(dir, L.EXE)); times[kind].push([app.pageMs, app.composerMs, app.readyMs])
  if (!app.ready) check(false, `${kind} 第 ${i + 1} 次打开失败`)
  await sleep(12_500); await L.quit(app); await sleep(800)
}
note('启动用时（页面出现、输入框、pi 就绪，毫秒）', times)
check(cacheFiles()?.length === 1, '反复开关后缓存还只有一份', cacheFiles())
// 缓存坏掉也要能开
{
  const files = [...L.fileList(cacheRoot).values()]; const { writeFileSync } = await import('node:fs')
  for (const f of files) writeFileSync(f, Buffer.from('broken'))
  app = await L.startApp(join(dir, L.EXE)); check(app.ready, '编译缓存损坏时照常打开', app.readyMs); await L.quit(app)
}
// 第二份同时点开：只该有一个实例
{
  app = await L.startApp(join(dir, L.EXE))
  const second = await L.runExe(join(dir, L.EXE), [], { timeout: 30_000 })
  check(second.code === 0 && !app.exit, '再点一次只唤起已开的窗口', second)
  // 手动覆盖安装时砚还开着（用户双击新安装包）
  const over = await L.runExe(setup, ['/S'])
  check(over.code === 0, '砚开着时覆盖安装（静默）', over)
  await sleep(1000)
  const t2 = await L.compareTree(dir, ref); check(!t2.missingCount && !t2.changedCount && !t2.extraCount, '覆盖安装后文件完整', t2)
  app = await L.startApp(join(dir, L.EXE)); check(app.ready, '覆盖安装后能打开')
  await L.quit(app)
}
note('主进程日志里的报错', L.appLogs().split('\n').filter((l) => /error|错误|失败/i.test(l)).slice(-15))
// 卸载：默认保留数据
{
  const un = /"([^"]+)"/.exec(L.installInfo()[0].Uninstall)[1]
  await L.runExe(un, ['/S', '/currentuser'])
  await L.waitFor('卸载完', () => !existsSync(join(dir, L.EXE)), 60_000)
  await sleep(4000)
  check(!existsSync(join(dir, L.EXE)) && !L.installInfo().length, '卸载干净', { left: existsSync(dir) ? readdirSync(dir) : [], info: L.installInfo() })
  check(L.sessionFiles().length > 0, '卸载后会话还在')
}
if (!custom) {
  const home = 'D:\\便携 砚'; mkdirSync(home, { recursive: true }); const exe = join(home, 'Inkstone-portable.exe'); copyFileSync(portable, exe)
  rmSync(L.USER_DATA, { recursive: true, force: true }); rmSync(L.INK, { recursive: true, force: true })
  const first = await L.startApp(exe)
  check(first.composer && first.ready, '便携版能打开，pi 就绪', { page: first.pageMs, ready: first.readyMs })
  await first.ui.shot('便携版')
  const st = await L.status(first); check(st.portable === true && st.automatic === false, '便携版不走自动更新', st)
  note('便携版 pi', await first.ui.ev('window.yan.piInfo()'))
  await sleep(12_000); await first.ui.ev('void window.yan.win.requestExit(); true').catch(() => {})
  await L.waitFor('便携版退出', () => first.exit, 60_000)
  note('便携版数据夹', readdirSync(home)); 
  check(!existsSync(L.USER_DATA) || readdirSync(L.USER_DATA).length === 0, '便携版没在系统目录留编译缓存或数据', existsSync(L.USER_DATA) ? readdirSync(L.USER_DATA) : [])
  const again = await L.startApp(exe); check(again.ready, '便携版第二次打开', { page: again.pageMs, ready: again.readyMs }); await again.ui.ev('void window.yan.win.requestExit(); true').catch(() => {}); await L.waitFor('便携版退出', () => again.exit, 60_000)
  await sleep(2000)
  note('临时目录残留', readdirSync(process.env.TEMP).filter((n) => /^ns.*tmp$|yan|砚/i.test(n)))
}
L.finish()
