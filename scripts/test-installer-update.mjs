// 真装真卸一个迷你程序，核对安装器在更新时的行为。只在 Windows 上、设了 YAN_INSTALLER_TEST=1 或在 CI 里才跑：
// 用的是单独的应用标识、目录和缓存名，不碰已装的砚，也不建快捷方式。
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { reportSkip } from './lib/test-skip.mjs'

if (process.platform !== 'win32' || !(process.env.YAN_INSTALLER_TEST === '1' || process.env.CI)) {
  reportSkip('安装器实测只在 Windows 上、设了 YAN_INSTALLER_TEST=1 或在 CI 里运行')
  process.exit(0)
}

const root = resolve(import.meta.dirname, '..')
const base = mkdtempSync(join(tmpdir(), 'yan-installer-'))
const PRODUCT = '砚安装测试'
const EXE = `${PRODUCT}.exe`
const launches = join(base, 'launches.txt')
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
let failed = 0
const ok = (value, label, detail = '') => {
  if (!value) failed++
  console.log(`  ${value ? '✓' : '✗'} ${label}${value ? '' : ` ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`)
}

function compileFakeApp(out) {
  const source = join(base, 'app.cs')
  writeFileSync(source, '\ufeff' + `using System; using System.IO; using System.Threading;
static class App {
  static void Main(string[] args) {
    if (args.Length > 1 && args[0] == "hold") { using (new FileStream(args[1], FileMode.Open, FileAccess.Read, FileShare.Read)) { Console.WriteLine("ready"); Thread.Sleep(Timeout.Infinite); } }
    if (args.Length > 0 && args[0] == "stay") { Console.WriteLine("ready"); Thread.Sleep(Timeout.Infinite); }
    File.AppendAllText(@"${launches}", string.Join(" ", args) + "\\n");
  }
}`)
  const csc = join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  const result = spawnSync(csc, ['/nologo', '/target:exe', `/out:${out}`, source], { encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 0, String(result.error ?? result.stdout))
}

const files = (dir) => existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => relative(dir, join(entry.parentPath, entry.name))).sort() : []
const content = (dir) => Object.fromEntries(files(dir).filter((name) => !/^(Uninstall |uninstallerIcon)/.test(name)).map((name) => [name, readFileSync(join(dir, name)).toString('base64')]))
const same = (dir, want) => { const got = content(dir); const names = new Set([...Object.keys(got), ...Object.keys(want)]); return [...names].filter((name) => got[name] !== want[name]) }

function buildVersion(version, fakeApp) {
  const app = join(base, `app-${version}`)
  const put = (name, data) => { mkdirSync(join(app, name, '..'), { recursive: true }); writeFileSync(join(app, name), data) }
  put(EXE, readFileSync(fakeApp))
  put('LICENSE.electron.txt', 'license')
  put('resources/app.asar', randomBytes(2 << 20))
  put('resources/big.bin', randomBytes(24 << 20))
  put('resources/tools/helper.exe', readFileSync(fakeApp))
  put('resources/tools/深一层/说明 文件.txt', version)
  put(`resources/only-${version}.txt`, version)
  put('locales/zh-CN.pak', randomBytes(4096))
  const out = join(base, `out-${version}`)
  const config = { extends: join(root, 'electron-builder.yml'), appId: 'com.yudatoux.yan.installer-test', productName: PRODUCT, directories: { output: out, buildResources: join(root, 'build') }, extraMetadata: { version, name: 'yan-installer-test' }, nsis: { createDesktopShortcut: false, createStartMenuShortcut: false, artifactName: 'yan-installer-test.exe' } }
  const configFile = join(base, `config-${version}.json`)
  writeFileSync(configFile, JSON.stringify(config))
  const result = spawnSync(process.execPath, [join(root, 'node_modules', 'electron-builder', 'cli.js'), '--win', 'nsis', '--x64', '--prepackaged', app, '--publish', 'never', '--config', configFile], { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 64 << 20 })
  assert.equal(result.status, 0, `打包失败\n${result.stdout}\n${result.stderr}`)
  return { setup: join(out, 'yan-installer-test.exe'), want: content(app) }
}

const run = (exe, args) => new Promise((done) => {
  const started = Date.now()
  const child = spawn(exe, args, { stdio: 'ignore', windowsVerbatimArguments: true })
  const timer = setTimeout(() => { child.kill(); done({ code: '超时：多半是弹了系统框', seconds: 90 }) }, 90_000)
  child.on('exit', (code) => { clearTimeout(timer); done({ code, seconds: (Date.now() - started) / 1000 }) })
})
const helper = async (exe, args, cwd) => {
  const child = spawn(exe, args, { stdio: ['ignore', 'pipe', 'ignore'], cwd, windowsHide: true })
  await new Promise((done) => child.stdout.once('data', done))
  return child
}
const stop = (child) => new Promise((done) => { if (child.exitCode !== null || child.signalCode !== null) return done(); child.once('exit', done); child.kill() })

const dir = join(base, '安装 目录', 'app')
const stage = `${dir}.yan-new`
const aside = `${dir}.yan-old`
const takeLaunches = async () => { await sleep(1500); const text = existsSync(launches) ? readFileSync(launches, 'utf8').trim() : ''; rmSync(launches, { force: true }); return text }

try {
  const tool = join(base, 'tool.exe')
  compileFakeApp(tool)
  const one = buildVersion('1.0.1', tool)
  const two = buildVersion('1.0.2', tool)
  const reset = async () => { const result = await run(one.setup, ['/S', `/D=${dir}`]); assert.equal(result.code, 0, '装旧版失败'); await takeLaunches(); assert.deepEqual(same(dir, one.want), []) }
  const update = () => run(two.setup, ['--updated', '/S', '--force-run', `/D=${dir}`])
  const updated = async (label, { aside: left = false } = {}) => {
    const result = await update()
    ok(result.code === 0 && same(dir, two.want).length === 0, `${label}：换成新版，文件逐个一致（${result.seconds.toFixed(1)} 秒）`, { result, differ: same(dir, two.want) })
    ok(!existsSync(stage) && (left || !existsSync(aside)) && !existsSync(join(dir, '.yan-new')), `${label}：没留下暂存夹`)
    const args = await takeLaunches()
    ok(args === '--updated', `${label}：重新打开了一次`, args)
  }
  const kept = async (label, reason) => {
    const result = await update()
    ok(result.code === 2 && same(dir, one.want).length === 0, `${label}：旧版一个文件没少（${result.seconds.toFixed(1)} 秒）`, { result, differ: same(dir, one.want) })
    const args = await takeLaunches()
    ok(args === `--updated --update-kept=${reason}`, `${label}：重新打开旧版并说明原因`, args)
  }

  await reset()
  await updated('正常更新')

  await reset()
  {
    const stuck = await helper(join(dir, EXE), ['stay'])
    await updated('剩一个没退的进程')
    await sleep(300)
    ok(stuck.exitCode !== null || stuck.signalCode !== null, '剩一个没退的进程：已结束它')
    await stop(stuck)
  }

  await reset()
  {
    const shell = await helper(tool, ['stay'], join(dir, 'resources', 'tools', '深一层'))
    await updated('有程序停在安装目录的子文件夹里')
    await stop(shell)
  }

  await reset()
  {
    const holder = await helper(tool, ['hold', join(dir, 'resources', 'app.asar')])
    await kept('文件一直被占用', 'busy')
    ok(!existsSync(stage) && !existsSync(aside), '文件一直被占用：没留下暂存夹', files(aside))
    await stop(holder)
  }

  await reset()
  {
    const holder = await helper(tool, ['hold', join(dir, 'resources', 'app.asar')])
    setTimeout(() => holder.kill(), 10_000)
    await updated('文件被占用十秒')
    await stop(holder)
  }

  await reset()
  {
    // 挪到旁边的旧文件里有正在运行的小工具：换得成新版，只是那份旧文件当场删不掉
    const tool = await helper(join(dir, 'resources', 'tools', 'helper.exe'), ['stay'])
    await updated('有小工具还在运行', { aside: true })
    await stop(tool)
  }
  await updated('小工具退出后再更新')

  await reset()
  {
    mkdirSync(join(stage, 'resources'), { recursive: true })
    writeFileSync(join(stage, 'resources', 'big.bin'), 'x')
    const holder = await helper(tool, ['hold', join(stage, 'resources', 'big.bin')])
    await kept('新版解压不完整', 'unpack')
    await stop(holder)
  }
  await updated('放开占用后再更新')

  await run(join(dir, `Uninstall ${PRODUCT}.exe`), ['/S', '/currentuser'])
  for (let i = 0; i < 40 && existsSync(join(dir, EXE)); i++) await sleep(250)
  ok(!existsSync(join(dir, EXE)), '卸载干净', files(dir))
} finally {
  await sleep(500)
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  rmSync(join(process.env.LOCALAPPDATA ?? base, 'yan-installer-test-updater'), { recursive: true, force: true })
}
if (failed) process.exit(1)
console.log('安装器更新实测全部通过')
