// 安装这一段的失败：砚赖着不退、文件被别的程序占着、安装器半路被杀
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startFakeModel } from '../debug/lib/fake-model.mjs'
import * as L from './lib.mjs'
const { check, note, log, sleep } = L
const FROM = process.env.LAB_FROM; const TO = process.env.LAB_TO; const only = process.env.LAB_ONLY
const folder = (v) => join(process.env.LAB_PKG, v); const setupOf = (v) => join(folder(v), `Inkstone-${v}-win-1-setup.exe`)
const fake = await startFakeModel(); const gh = await L.fakeGithub(); let dir; let app; let seeded = false
const custom = process.env.LAB_DIR
const reset = async () => {
  if (dir) { L.killAll(dir); await sleep(1000) }
  const r = await L.runExe(setupOf(FROM), ['/S', ...(custom ? [`/D=${custom}`] : [])]); if (r.code !== 0) throw new Error('装旧版失败 ' + JSON.stringify(r)); dir = L.installInfo()[0].Location; L.trustTestKey(dir)
  if (!seeded) { L.seedUser(fake.port, 'D:\\实测 项目'); await gh.publish(FROM, folder(FROM)); app = await L.startApp(join(dir, L.EXE)); await L.skipGuide(app); await sleep(2000); await L.quit(app); await gh.publish(TO, folder(TO)); seeded = true }
  const prefs = join(L.USER_DATA, 'update-preferences.json'); if (existsSync(prefs)) { const { readFileSync } = await import('node:fs'); const p = JSON.parse(readFileSync(prefs, 'utf8')); delete p.installTried; delete p.installTriedByExe; writeFileSync(prefs, JSON.stringify(p)) }
  app = await L.startApp(join(dir, L.EXE)); const st = await L.waitPhase(app, ['downloaded', 'error'], 180_000); if (st.phase !== 'downloaded') throw new Error('没下好 ' + JSON.stringify(st))
}
const install = async (opts) => { const out = await app.ui.ev(`window.yan.appUpdate.install(${JSON.stringify(TO)})`); if (!out.ok) throw new Error('安装没被接受 ' + JSON.stringify(out)); return L.watchInstall(app, dir, opts) }
const good = async (label, marks) => {
  check(!marks.timeout && L.installInfo()[0]?.Version === TO, `${label}：装上了新版`, { info: L.installInfo(), marks })
  const t = await L.compareTree(dir, L.referenceTree(setupOf(TO), TO)); check(!t.missingCount && !t.changedCount && !t.extraCount, `${label}：文件完整`, t); check(!existsSync(join(dir, '.yan-new')), `${label}：没留暂存夹`)
  check(marks.newPid, `${label}：砚自己重新打开`)
}
const hold = (file, seconds, share = 'Read') => { const script = `$f=[IO.File]::Open('${file.replaceAll("'", "''")}','Open','Read','${share}'); Write-Output held; Start-Sleep ${seconds}; $f.Close()`; const p = join(L.OUT, `hold-${Date.now()}.ps1`); writeFileSync(p, '\ufeff' + script); return spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', p], { stdio: 'ignore' }) }
const CASES = {
  async 砚的子进程赖着不退() {
    await reset(); const stuck = spawn(join(dir, L.EXE), ['-e', 'setInterval(()=>{},1000)'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore' }); const t = Date.now()
    const marks = await install(); note('赖着不退时的时间线', marks); await good('赖着不退', marks); check(stuck.exitCode !== null || stuck.signalCode !== null, '赖着的进程被结束了', { ms: Date.now() - t })
  },
  async 内置工具还在跑() {
    await reset(); const rg = join(dir, 'resources', 'search-tools', 'rg.exe'); const stuck = spawn(rg, ['x'], { stdio: ['pipe', 'ignore', 'ignore'] }); await sleep(300); log('rg 在跑', stuck.exitCode)
    const marks = await install(); note('rg 占着时的时间线', marks); await good('rg 占着', marks); stuck.kill()
  },
  async 文件被占用几秒() {
    await reset(); const h = hold(join(dir, 'resources', 'yan-cli', 'yan.mjs'), 14); await sleep(1200)
    const marks = await install(); note('占用几秒的时间线', marks); await good('占用几秒', marks); h.kill()
  },
  async 有终端停在安装目录() {
    await reset(); const c = spawn('cmd.exe', ['/k'], { cwd: join(dir, 'resources', 'yan-cli'), stdio: ['pipe', 'ignore', 'ignore'] }); await sleep(500)
    const marks = await install(); note('终端停在目录里的时间线', marks); await good('终端停在目录里', marks); c.kill()
  },
  async 文件一直被占用() {
    await reset(); const h = hold(join(dir, 'resources', 'app.asar'), 600); await sleep(1500)
    const marks = await install({ ms: 120_000 }); note('一直占用的时间线', marks); L.dump('一直占用', dir)
    note('窗口', L.windows()); note('安装记录', L.installInfo()); h.kill(); await sleep(1500)
    const which = L.installInfo()[0]?.Version; const t = existsSync(join(dir, L.EXE)) ? await L.compareTree(dir, L.referenceTree(setupOf(which === TO ? TO : FROM), which === TO ? TO : FROM), { ignore: (k) => k === 'resources\\app.asar' }) : '程序没了'
    check(typeof t === 'object' && !t.missingCount && !t.changedCount, '一直占用：装不上时旧版完整留着', { which, t, files: readdirSync(dir) })
    check(!!L.mainProcess(L.appProcesses(dir)), '一直占用：装不上时砚会重新打开', L.windows())
    spawnSync('taskkill', ['/IM', `Inkstone-${TO}-win-1-setup.exe`, '/F'], { stdio: 'ignore' }); L.killAll(dir); await sleep(1500)
    const a2 = await L.startApp(join(dir, L.EXE)).catch((e) => String(e)); check(a2.ready, '一直占用：之后手动打开仍可用', typeof a2 === 'string' ? a2 : undefined); if (a2.ui) { note('失败后更新状态', await L.status(a2)); await L.quit(a2) }
  },
  async 安装器半路被杀() {
    await reset(); const out = await app.ui.ev(`window.yan.appUpdate.install(${JSON.stringify(TO)})`); check(out.ok, '开始安装')
    await L.waitFor('开始解压', () => existsSync(join(dir, '.yan-new')), 60_000, 50); await sleep(1500)
    spawnSync('taskkill', ['/IM', `Inkstone-${TO}-win-1-setup.exe`, '/F', '/T'], { stdio: 'ignore' }); await sleep(2000)
    note('被杀后安装目录', existsSync(dir) ? readdirSync(dir) : '没了'); note('安装记录', L.installInfo()); L.screenshot('半路被杀')
    const cached = join(L.CACHE, 'pending', `Inkstone-${TO}-win-1-setup.exe`); check(existsSync(cached) || existsSync(setupOf(TO)), '缓存里的安装包还在', L.fileList(L.CACHE).size)
    const r = await L.runExe(setupOf(TO), ['/S', ...(custom ? [`/D=${custom}`] : [])]); check(r.code === 0, '重新运行安装包能装好', r)
    const t = await L.compareTree(dir, L.referenceTree(setupOf(TO), TO)); check(!t.missingCount && !t.changedCount && !t.extraCount, '重装后文件完整', t); check(!existsSync(join(dir, '.yan-new')), '重装后暂存夹清掉了')
    const a2 = await L.startApp(join(dir, L.EXE)); check(a2.ready, '重装后能打开'); await L.quit(a2)
  }
}
for (const [name, run] of Object.entries(CASES)) { if (only && !only.split(',').includes(name)) continue; log(`\n=== ${name}`); try { await run() } catch (e) { check(false, `${name} 中途出错`, String(e?.stack ?? e)); L.dump(name, dir); spawnSync('taskkill', ['/IM', `Inkstone-${TO}-win-1-setup.exe`, '/F', '/T'], { stdio: 'ignore' }); L.killAll(dir); await sleep(1500) } }
note('更新日志', L.updateLog().slice(-60)); gh.restore(); L.finish()
