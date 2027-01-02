import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { constants } from 'node:module'
import { basename, dirname, join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile, { tempDir }) => {
  const tmp = await tempDir()
  const { compileCacheDir, compileCacheHome, startCompileCache, settleCompileCache } = await compile('src/main/compile-cache.ts')
  const user = join(tmp, 'user')
  ok(dirname(compileCacheDir(user, '1.0.0/坏 名:字')) === join(user, 'main-compile-cache'), '每个构建一个子目录，名字里没有路径分隔符')
  ok(compileCacheDir(user, 'a') !== compileCacheDir(user, 'b'), '不同构建用不同目录')

  const root = join(user, 'main-compile-cache')
  for (const name of ['旧版', '更旧']) { mkdirSync(join(root, name), { recursive: true }); writeFileSync(join(root, name, 'x'), 'x') }
  let asked = ''
  startCompileCache(user, 'now', (dir) => { asked = dir; mkdirSync(dir, { recursive: true }); return { status: constants.compileCacheStatus.ENABLED } })
  ok(asked === compileCacheDir(user, 'now'), '缓存开在本次构建的目录')
  ok(readdirSync(root).length === 3, '启动时不删东西，不占启动时间')
  let flushed = 0
  await settleCompileCache(() => { flushed++ })
  ok(flushed === 1, '空下来再落盘')
  ok(JSON.stringify(readdirSync(root)) === JSON.stringify([basename(asked)]), '只留本次构建的缓存')

  let threw = false
  try { startCompileCache(user, 'now', () => { throw new Error('目录不可写') }) } catch { threw = true }
  ok(!threw, '缓存开不了不影响启动')

  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  ok(pkg.main === './out/main/launch.js', '程序从 launch 进，先开缓存再加载主程序')
  const launch = readFileSync('src/main/launch.ts', 'utf8')
  ok(!/^\s+launch: resolve/m.test(readFileSync('electron.vite.config.ts', 'utf8')), '入口单独打包，不进主程序的打包图，否则内置 pi 的路径会错')
  ok(launch.indexOf('startCompileCache(') < launch.indexOf('await import('), '缓存在加载主程序之前打开')

  const fallback = () => '默认'
  ok(compileCacheHome({}, [], fallback) === '默认', '没有指定时放在默认用户数据目录')
  ok(compileCacheHome({ YAN_USER_DATA: ' d1 ' }, ['--yan-user-data=d2'], fallback) === 'd1' && compileCacheHome({}, ['x', '--yan-user-data=d2'], fallback) === 'd2', '跟着指定的用户数据目录走')
  ok(compileCacheHome({ PORTABLE_EXECUTABLE_DIR: 'E:/' }, [], fallback) === null, '便携版不存缓存')

  const work = join(tmp, 'real'), big = join(tmp, 'big.cjs')
  writeFileSync(big, `exports.f = () => 1\n${'function pad() { return 1 }\n'.repeat(2000)}`)
  const once = () => execFileSync(process.execPath, ['-e', `const m = require('node:module'); m.enableCompileCache(${JSON.stringify(work)}); require(${JSON.stringify(big)}).f(); m.flushCompileCache?.()`])
  once()
  ok(existsSync(work) && readdirSync(work, { recursive: true }).length > 1, 'Node 真的写出了编译缓存')
})
