import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import lockfile from 'proper-lockfile'
import { isolatedChildEnv } from './lib/test-env.mjs'

let checks = 0
const ok = (condition, label, detail = '') => {
  assert.ok(condition, detail ? `${label}: ${detail}` : label)
  checks++
  console.log(`  ✓ ${label}`)
}

const root = await mkdtemp(join(tmpdir(), 'inkstone-pi-settings-lock-'))
try {
  const mainBundle = join(root, 'main.mjs')
  await build({
    entryPoints: ['src/main/native-compaction-line.ts'],
    outfile: mainBundle,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'silent',
    banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" }
  })
  const { modifyPiSettings } = await import(pathToFileURL(mainBundle).href)

  const mainChild = join(root, 'main-child.mjs')
  await writeFile(mainChild, `
import { modifyPiSettings } from ${JSON.stringify(pathToFileURL(mainBundle).href)}
const [file, key, count] = process.argv.slice(2)
let locked = 0
for (let i = 0; i < Number(count); i++) {
  for (;;) {
    try {
      await modifyPiSettings(file, (settings) => ({ next: { ...settings, [key]: (settings?.[key] ?? 0) + 1 }, result: null }))
      break
    } catch (error) {
      if (error?.code !== 'ELOCKED') throw error
      locked++
    }
  }
  await new Promise((done) => setTimeout(done, Math.random() * 8))
}
console.log(JSON.stringify({ locked }))
`)
  const run = (script, args) => new Promise((done, fail) => {
    const child = spawn(process.execPath, [script, ...args], { env: isolatedChildEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('error', fail)
    child.on('close', (code) => (code === 0 ? done(out) : fail(new Error(`child exited ${code}: ${err}`))))
  })

  console.log('\n--- 并发：多个进程同时改 settings.json ---')
  const shared = join(root, 'settings.json')
  await writeFile(shared, JSON.stringify({ keep: 'user-value', nested: { a: 1 } }), 'utf8')
  await Promise.all([
    run(mainChild, [shared, 'a', '40']),
    run(mainChild, [shared, 'b', '40']),
    run(mainChild, [shared, 'c', '40'])
  ])
  const merged = JSON.parse(await readFile(shared, 'utf8'))
  ok(merged.a === 40 && merged.b === 40 && merged.c === 40, '三个进程各改自己的键，计数一次都没丢', JSON.stringify(merged))
  ok(merged.keep === 'user-value' && merged.nested.a === 1, '原有的其他键都还在', JSON.stringify(merged))
  const leftovers = (await readdir(root)).filter((name) => name.startsWith('settings.json.'))
  ok(leftovers.length === 0, '结束后没有遗留 .lock 目录或 .tmp 文件', leftovers.join(','))

  console.log('\n--- 与 pi 原生的 proper-lockfile 是同一把锁 ---')
  const file = join(root, 'compat', 'settings.json')
  await mkdir(join(root, 'compat'), { recursive: true })
  await writeFile(file, JSON.stringify({ base: 1 }), 'utf8')
  const release = lockfile.lockSync(file, { realpath: false })
  ok((await stat(`${file}.lock`)).isDirectory(), 'pi 的 lockSync(settings.json) 用的锁目录是 settings.json.lock')
  const startedAt = Date.now()
  let mainError
  try {
    await modifyPiSettings(file, (settings) => ({ next: { ...settings, mine: 1 }, result: null }))
  } catch (error) {
    mainError = error
  }
  ok(mainError?.code === 'ELOCKED' && Date.now() - startedAt >= 150, '锁被 pi 占着：主进程按 pi 的节奏重试约 200ms 后报错，不是静默写入', `${mainError?.code} ${Date.now() - startedAt}ms`)
  ok(JSON.stringify(JSON.parse(await readFile(file, 'utf8'))) === JSON.stringify({ base: 1 }), '失败时 settings.json 保持原样')
  release()
  await modifyPiSettings(file, (settings) => ({ next: { ...settings, mine: 1 }, result: null }))
  const afterRelease = JSON.parse(await readFile(file, 'utf8'))
  ok(afterRelease.mine === 1 && afterRelease.base === 1, 'pi 释放后主进程能正常写，互不覆盖')

  let nativeBlockedInMain = ''
  await modifyPiSettings(file, () => {
    try {
      lockfile.lockSync(file, { realpath: false })
    } catch (error) {
      nativeBlockedInMain = error.code
    }
    return { result: null }
  })
  ok(nativeBlockedInMain === 'ELOCKED', '砚主进程写入期间，pi 的 lockSync 会被挡住')
  ok(!(await stat(`${file}.lock`).then(() => true, () => false)), '写完后释放了锁')

  console.log('\n--- 过期的锁 ---')
  const stale = join(root, 'stale', 'settings.json')
  await mkdir(join(root, 'stale'), { recursive: true })
  await writeFile(stale, JSON.stringify({ base: 1 }), 'utf8')
  await mkdir(`${stale}.lock`)
  const old = new Date(Date.now() - 30_000)
  await utimes(`${stale}.lock`, old, old)
  await modifyPiSettings(stale, (settings) => ({ next: { ...settings, mine: 1 }, result: null }))
  ok(JSON.parse(await readFile(stale, 'utf8')).mine === 1, '主进程：超过 10 秒没更新的锁按过期处理')

  const lockStub = {
    name: 'lockfile-stub',
    setup(b) {
      b.onResolve({ filter: /^proper-lockfile$/ }, () => ({ path: 'lockfile', namespace: 'lock-stub' }))
      b.onLoad({ filter: /.*/, namespace: 'lock-stub' }, () => ({
        loader: 'js',
        contents: `export default { lock: async () => {
  const plan = globalThis.__lockPlan
  plan.calls++
  if (plan.failures.length) throw Object.assign(new Error(plan.failures[0]), { code: plan.failures.shift() })
  return async () => { plan.released++ }
} }`
      }))
    }
  }
  const stubbedBundle = join(root, 'lock-stubbed.mjs')
  await build({ entryPoints: [resolve('src/main/pi-settings-file-lock.ts')], outfile: stubbedBundle, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent', plugins: [lockStub] })
  const stubbed = await import(pathToFileURL(stubbedBundle).href)
  globalThis.__lockPlan = { calls: 0, released: 0, failures: ['ELOCKED', 'EPERM', 'EBUSY'] }
  let ran = 0
  await stubbed.withPiSettingsFileLock(join(root, 'stub', 'settings.json'), async () => { ran++ })
  ok(ran === 1 && globalThis.__lockPlan.calls === 4 && globalThis.__lockPlan.released === 1, '主进程：ELOCKED/EPERM/EBUSY 都按被占用重试，取到锁后执行并释放', JSON.stringify(globalThis.__lockPlan))
  globalThis.__lockPlan = { calls: 0, released: 0, failures: ['EACCES'] }
  const denied = await stubbed.withPiSettingsFileLock(join(root, 'stub', 'settings.json'), async () => 'ran').catch((error) => error)
  ok(denied?.code === 'EACCES' && globalThis.__lockPlan.calls === 1, '主进程：其它错误码不重试，直接抛出')
  globalThis.__lockPlan = { calls: 0, released: 0, failures: Array.from({ length: 20 }, () => 'EPERM') }
  const exhausted = await stubbed.withPiSettingsFileLock(join(root, 'stub', 'settings.json'), async () => 'ran').catch((error) => error)
  ok(exhausted?.code === 'EPERM' && globalThis.__lockPlan.calls === 10, '主进程：EPERM 持续不消时最多尝试 10 次后抛出', JSON.stringify(globalThis.__lockPlan))

  console.log('\n--- 文件不存在时 ---')
  const fresh = join(root, 'fresh', 'settings.json')
  await modifyPiSettings(fresh, (settings) => ({ next: { ...(settings ?? {}), first: true }, result: null }))
  ok(JSON.parse(await readFile(fresh, 'utf8')).first === true, '主进程：settings.json 还不存在时也能取锁并创建')

  console.log(`${checks}/${checks} 通过`)
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }).catch(() => undefined)
}
