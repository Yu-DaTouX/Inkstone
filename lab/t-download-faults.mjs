// 下载这一段的失败：断网、中途退出、签名不对、没传签名、包坏了、接口限流
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { startFakeModel } from '../debug/lib/fake-model.mjs'
import * as L from './lib.mjs'
const { check, note, log, sleep } = L
const FROM = process.env.LAB_FROM; const TO = process.env.LAB_TO
const folder = (v) => join(process.env.LAB_PKG, v); const setupOf = (v) => join(folder(v), `Inkstone-${v}-win-1-setup.exe`)
const fake = await startFakeModel()
check((await L.runExe(setupOf(FROM), ['/S'])).code === 0, '装旧版'); const dir = L.installInfo()[0].Location; const exe = join(dir, L.EXE)
L.trustTestKey(dir); L.seedUser(fake.port, 'D:\\实测 项目')
const gh = await L.fakeGithub(); await gh.publish(FROM, folder(FROM))
let app = await L.startApp(exe); await L.skipGuide(app); await sleep(3000); await L.quit(app)
const size = statSync(setupOf(TO)).size
const noOld = () => { for (const n of ['installer.exe', 'current.blockmap']) rmSync(join(L.CACHE, n), { force: true }) } // 没有旧包可比：整包下，量才够大
const cacheState = () => existsSync(L.CACHE) ? [...L.fileList(L.CACHE)].map(([k, p]) => [k, statSync(p).size]) : []
const tail = (n = 12) => L.updateLog().slice(-n)
const clearCache = () => rmSync(L.CACHE, { recursive: true, force: true })
const CASES = {
  async 断网再连上() {
    noOld(); await gh.publish(TO, folder(TO)); gh.fault = { mbps: 15, cutAfter: 60e6 }; gh.resetCount()
    app = await L.startApp(exe); const t = Date.now()
    await L.waitFor('断网', () => gh.fault.offline, 120_000, 200); const cutAt = Date.now()
    log('断网时的状态', await L.status(app)); await app.ui.shot('断网')
    const st = await L.waitPhase(app, ['error', 'downloaded'], 400_000)
    check(st.phase === 'error' && st.failedStage === 'download' && st.error, '断网后给出能看懂的下载失败提示', { ...st, seconds: (Date.now() - cutAt) / 1000 })
    note('断网后多久报出来（秒）', (Date.now() - cutAt) / 1000); note('断网后的缓存夹', cacheState())
    check(app.ui.errors.length === 0 && !app.exit, '断网期间砚照常开着', app.ui.errors)
    gh.fault = { mbps: 30 }; gh.resetCount()
    const again = await app.ui.ev(`window.yan.appUpdate.download(${JSON.stringify(TO)})`); log('点重试', again)
    const ok = await L.waitPhase(app, ['downloaded', 'error'], 120_000)
    check(ok.phase === 'downloaded', '恢复网络后点重试能下完', ok)
    check(gh.bytes < size - 30e6, '接着下，没有从头来', { bytes: gh.bytes, size })
    note('日志', tail()); await L.quit(app)
  },
  async 下到一半退出再开() {
    clearCache(); gh.fault = { mbps: 10 }; gh.resetCount(); await gh.publish(TO, folder(TO))
    const { writeFileSync } = await import('node:fs'); const pref = join(L.USER_DATA, 'update-preferences.json'); log('偏好', existsSync(pref) ? (await import('node:fs')).readFileSync(pref, 'utf8') : '无'); rmSync(pref, { force: true })
    app = await L.startApp(exe); await L.waitFor('下到 50 MB', () => gh.bytes > 50e6, 120_000, 200)
    const t = Date.now(); const gone = await L.quit(app); check(gone && Date.now() - t < 15_000, '下载中退出不拖延', { ms: Date.now() - t, gone })
    await sleep(1000); check(!L.appProcesses(dir).length, '退出后没有残留进程'); note('退出后的缓存夹', cacheState())
    gh.fault = {}; gh.resetCount(); app = await L.startApp(exe)
    const ok = await L.waitPhase(app, ['downloaded', 'error'], 120_000); check(ok.phase === 'downloaded', '再打开接着下完', ok); check(gh.bytes < size - 5e6, '用上了已下的部分', { bytes: gh.bytes, size })
    note('日志', tail(8)); 
    // 下好没装，退出（没看过提醒所以不会自动装）再开：不该重新下载
    await L.quit(app); await sleep(1500); check(L.installInfo()[0].Version === FROM, '没同意过自动安装时，退出不会偷偷装'); gh.resetCount(); app = await L.startApp(exe)
    const ready = await L.waitPhase(app, ['downloaded', 'error'], 60_000); check(ready.phase === 'downloaded' && gh.bytes < 3e6, '已下好的不重复下载', { bytes: gh.bytes, phase: ready.phase }); await L.quit(app)
  },
  async 签名不对() {
    clearCache(); rmSync(join(L.USER_DATA, 'update-preferences.json'), { force: true }); await gh.publish(TO, folder(TO), { key: L.makeKey() }); gh.fault = {}; gh.resetCount()
    app = await L.startApp(exe); const st = await L.waitPhase(app, ['downloaded', 'error'], 120_000)
    check(st.phase === 'error' && st.signature === 'mismatch', '别人的签名：拒绝安装', st); await app.ui.shot('签名不对')
    const inst = await app.ui.ev(`window.yan.appUpdate.install(${JSON.stringify(TO)})`); check(inst.ok === false, '这时点安装也不会装', inst)
    await sleep(500); note('缓存夹', cacheState()); check(!cacheState().some(([k, n]) => /pending/.test(k) && n > 1e6), '对不上的安装包没留在缓存里', cacheState())
    note('日志', tail(6)); await L.quit(app); await sleep(1000); check(L.installInfo()[0].Version === FROM, '退出后仍是旧版')
  },
  async 没传签名() {
    clearCache(); rmSync(join(L.USER_DATA, 'update-preferences.json'), { force: true }); await gh.publish(TO, folder(TO), { key: null }); gh.resetCount()
    app = await L.startApp(exe); const st = await L.waitPhase(app, ['downloaded', 'error'], 60_000)
    check(st.phase === 'error' && st.signature === 'missing' && gh.bytes < 1e6, '漏传签名：不下载大文件，说明原因', { st, bytes: gh.bytes })
    await gh.publish(TO, folder(TO)); const re = await app.ui.ev('window.yan.appUpdate.check()'); const ok = await L.waitPhase(app, ['downloaded', 'error'], 120_000); check(ok.phase === 'downloaded', '补传签名后重新检查就能下', { re: re.phase, ok }); await L.quit(app)
  },
  async 安装包坏了() {
    clearCache(); rmSync(join(L.USER_DATA, 'update-preferences.json'), { force: true }); await gh.publish(TO, folder(TO)); gh.fault = { tamper: 90e6 }; gh.resetCount()
    app = await L.startApp(exe); const st = await L.waitPhase(app, ['downloaded', 'error'], 240_000)
    check(st.phase === 'error', '内容被改过的安装包：不采用', st); note('为坏包一共下了多少', { bytes: gh.bytes, times: +(gh.bytes / size).toFixed(2) })
    gh.fault = {}; gh.resetCount(); await app.ui.ev(`window.yan.appUpdate.download(${JSON.stringify(TO)})`); const ok = await L.waitPhase(app, ['downloaded', 'error'], 120_000); check(ok.phase === 'downloaded', '换成好的以后点重试能下完', ok)
    note('日志', tail(10)); await L.quit(app)
  },
  async 接口限流() {
    clearCache(); rmSync(join(L.USER_DATA, 'update-preferences.json'), { force: true }); await gh.publish(TO, folder(TO)); gh.fault = { apiStatus: 403 }; gh.resetCount()
    app = await L.startApp(exe); const st = await L.waitPhase(app, ['downloaded', 'error', 'manual', 'current'], 120_000); check(st.phase === 'downloaded', 'GitHub 接口限流时仍能更新', st); note('经过 github.com 的安装包请求 / 直接找下载地址的请求', [gh.hits.filter((h) => h[0] === 'github.com' && /setup\.exe$/.test(h[2])).length, gh.hits.filter((h) => /^release-assets/.test(h[0]) && /setup\.exe$/.test(h[2])).length]); gh.fault = {}; await L.quit(app)
  }
}
for (const [name, run] of Object.entries(CASES)) { log(`\n=== ${name}`); try { await run() } catch (e) { check(false, `${name} 中途出错`, String(e?.stack ?? e)); L.dump(name, dir); L.killAll(dir); await sleep(1500) } gh.fault = {} }
gh.restore(); L.finish()
