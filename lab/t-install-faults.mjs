// 安装这一段的失败：砚赖着不退、文件被别的程序占着、安装器半路被杀
import { spawn, spawnSync } from 'node:child_process'
import { closeSync, existsSync, openSync, readdirSync, rmSync, statfsSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { startFakeModel } from '../debug/lib/fake-model.mjs'
import * as L from './lib.mjs'
const { check, note, log, sleep } = L
const FROM = process.env.LAB_FROM; const TO = process.env.LAB_TO; const only = process.env.LAB_ONLY
const folder = (v) => join(process.env.LAB_PKG, v); const setupOf = (v) => join(folder(v), `Inkstone-${v}-win-1-setup.exe`)
const fake = await startFakeModel(); const gh = await L.fakeGithub(); let dir; let app; let seeded = false
let custom = process.env.LAB_DIR
const fixed = Number(TO.split('.')[2]) >= 1350 // 修过的安装器
const ignoreKey = { ignore: (k) => k === 'resources\\app.asar' } // 换过测试公钥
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
  const t = await L.compareTree(dir, L.referenceTree(setupOf(TO), TO)); check(!t.missingCount && !t.changedCount && !t.extraCount, `${label}：文件完整`, t); check(!existsSync(join(dir, '.yan-new')) && !existsSync(`${dir}.yan-new`) && !existsSync(`${dir}.yan-old`), `${label}：没留暂存夹`)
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
    const marks = await install({ ms: 120_000 }); note('一直占用的时间线', marks); await sleep(6000); L.dump('一直占用', dir)
    if (fixed) { check(/--update-kept=busy/.test(marks.cmd ?? ''), '一直占用：重新打开时带着原因', marks.cmd); check(!L.windows().some((w) => /setup/i.test(w.ProcessName)), '一直占用：没有卡住的安装器窗口', L.windows()) }
    note('窗口', L.windows()); note('安装记录', L.installInfo()); h.kill(); await sleep(1500)
    const which = L.installInfo()[0]?.Version; const t = existsSync(join(dir, L.EXE)) ? await L.compareTree(dir, L.referenceTree(setupOf(which === TO ? TO : FROM), which === TO ? TO : FROM), { ignore: (k) => k === 'resources\\app.asar' }) : '程序没了'
    check(typeof t === 'object' && !t.missingCount && !t.changedCount, '一直占用：装不上时旧版完整留着', { which, t, files: readdirSync(dir) })
    check(!!L.mainProcess(L.appProcesses(dir)), '一直占用：装不上时砚会重新打开', L.windows())
    spawnSync('taskkill', ['/IM', `Inkstone-${TO}-win-1-setup.exe`, '/F'], { stdio: 'ignore' }); L.killAll(dir); await sleep(1500)
    const a2 = await L.startApp(join(dir, L.EXE)).catch((e) => String(e)); check(a2.ready, '一直占用：之后手动打开仍可用', typeof a2 === 'string' ? a2 : undefined); if (a2.ui) { note('失败后更新状态', await L.status(a2)); await L.quit(a2) }
  },
  async 安装器半路被杀() {
    await reset(); const out = await app.ui.ev(`window.yan.appUpdate.install(${JSON.stringify(TO)})`); check(out.ok, '开始安装')
    const stage = fixed ? `${dir}.yan-new` : join(dir, '.yan-new')
    check(await L.waitFor('开始解压', () => existsSync(stage), 60_000, 30), '等到开始解压'); await sleep(1500)
    spawnSync('taskkill', ['/IM', `Inkstone-${TO}-win-1-setup.exe`, '/F', '/T'], { stdio: 'ignore' }); await sleep(2000)
    note('被杀后安装目录', existsSync(dir) ? readdirSync(dir) : '没了'); note('安装记录', L.installInfo()); L.screenshot('半路被杀')
    if (fixed) {
      const t = await L.compareTree(dir, L.referenceTree(setupOf(FROM), FROM), ignoreKey); check(!t.missingCount && !t.changedCount, '半路被杀：旧版完整', t)
      const a1 = await L.startApp(join(dir, L.EXE)); check(a1.ready, '半路被杀：旧版还能打开'); await sleep(3000); await a1.ui.shot('半路被杀后打开'); note('之后的更新状态', await L.waitPhase(a1, ['downloaded', 'error'], 60_000))
      app = a1; const marks = await install(); note('再点一次安装的时间线', marks); await good('被杀后再点一次安装', marks); L.killAll(dir); await sleep(1500)
    } else {
      const r = await L.runExe(setupOf(TO), ['/S', ...(custom ? [`/D=${custom}`] : [])]); check(r.code === 0, '重新运行安装包能装好', r)
      const t = await L.compareTree(dir, L.referenceTree(setupOf(TO), TO)); check(!t.missingCount && !t.changedCount && !t.extraCount, '重装后文件完整', t); check(!existsSync(join(dir, '.yan-new')), '重装后暂存夹清掉了')
    }
    const a2 = await L.startApp(join(dir, L.EXE)); check(a2.ready, '重装后能打开'); await L.quit(a2)
  },
  // 一块单独的小盘：先量装好要多大，再照着留空间
  async 安装盘空间紧张() {
    const disk = (mb) => { const f = 'D:\\lab.vhdx'; const sc = join(L.OUT, 'disk.txt'); writeFileSync(sc, `create vdisk file="${f}" maximum=${mb} type=expandable\r\nselect vdisk file="${f}"\r\nattach vdisk\r\ncreate partition primary\r\nformat fs=ntfs quick label=lab\r\nassign letter=V\r\n`); log('小盘', String(spawnSync('diskpart', ['/s', sc], { encoding: 'utf8' }).stdout).slice(-300)) }
    const undisk = () => { const f = 'D:\\lab.vhdx'; const sc = join(L.OUT, 'undisk.txt'); writeFileSync(sc, `select vdisk file="${f}"\r\ndetach vdisk\r\n`); spawnSync('diskpart', ['/s', sc]); rmSync(f, { force: true }) }
    const free = () => Math.round(Number(statfsSync('V:\\').bavail) * statfsSync('V:\\').bsize / 1048576)
    const before = process.env.LAB_DISK_MB || 1300
    disk(Number(before)); const old = custom; custom = 'V:\\砚 程序\\yan-desktop'
    try {
      await reset(); note('小盘剩余（MB）', free())
      const pad = (mb) => { const fd = openSync('V:\\占位.bin', 'w'); const b = Buffer.alloc(1 << 20, 1); for (let i = 0; i < mb; i++) writeSync(fd, b); closeSync(fd) }
      // 放得下一份半：只能先卸后装
      pad(Math.max(0, free() - 300)); note('放不下两份时的剩余（MB）', free())
      let marks = await install(); note('放不下两份：时间线', marks); await good('放不下两份', marks); note('装完剩余（MB）', free())
      rmSync('V:\\占位.bin', { force: true })
      await reset(); pad(Math.max(0, free() - 1)); // 旧版自己装上以后只剩一点
      note('快满时的剩余（MB）', free()); marks = await install(); note('快满：时间线', marks); await sleep(5000); L.dump('快满', dir)
      const v = L.installInfo()[0]?.Version; const t = await L.compareTree(dir, L.referenceTree(setupOf(v), v), v === FROM ? ignoreKey : {}); check(!t.missingCount && !t.changedCount, `快满：留下的是一份完整的 ${v === TO ? '新版' : '旧版'}`, t); check(marks.newPid, '快满：砚重新打开了', marks)
    } finally { L.killAll(dir); await sleep(1500); note('V 盘上', existsSync('V:\\') ? readdirSync('V:\\', { recursive: false }) : '没了'); custom = old; dir = undefined; undisk() }
  }
}
for (const [name, run] of Object.entries(CASES)) { if (only && !only.split(',').includes(name)) continue; log(`\n=== ${name}`); try { await run() } catch (e) { check(false, `${name} 中途出错`, String(e?.stack ?? e)); L.dump(name, dir); spawnSync('taskkill', ['/IM', `Inkstone-${TO}-win-1-setup.exe`, '/F', '/T'], { stdio: 'ignore' }); L.killAll(dir); await sleep(1500) } }
note('更新日志', L.updateLog().slice(-60)); gh.restore(); L.finish()
