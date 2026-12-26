import { runSuite } from './lib/test-suite.mjs'

const stubs = {
  './settings': 'export const getSettings = async () => ({ ...globalThis.mp.settings }); export const patchSettings = async (p) => { globalThis.mp.log.push(p.magpieSync ? "save-on" : "save-off"); Object.assign(globalThis.mp.settings, p) }',
  './usage-stats-host': 'export const exportMagpieUsage = async () => { globalThis.mp.log.push("sync"); if (globalThis.mp.syncGate) await globalThis.mp.syncGate; if (globalThis.mp.syncFails) throw new Error("sync") }',
  './magpie-usage': 'export const removeMagpieUsage = async () => { globalThis.mp.log.push("remove") }',
  './paths': 'export const IS_PORTABLE = false, LEGACY_PI_AGENT_DIR = "agent", YAN_DIR = "yan"; export const hasExplicitDataDirOverride = () => globalThis.mp.privateDir',
  './sessions': 'export const SESSIONS_DIR = "sessions"',
  './usage-sources': 'export const subagentSessionsRoot = () => "subagents"',
  'node:fs': 'export const existsSync = () => globalThis.mp.installed',
  'node:child_process': `import { EventEmitter } from 'node:events'
export const execFile = (file, args, opts, done) => done(null, { stdout: globalThis.mp.running ? '"magpie.exe","1"' : '' })
export const spawn = () => { globalThis.mp.log.push('spawn'); const child = new EventEmitter(); child.exitCode = null; child.unref = () => {}; setImmediate(() => globalThis.mp.spawnFails ? child.emit('error', new Error('spawn')) : child.emit('spawn')); return child }`
}

await runSuite(import.meta.url, async (ok, compile, { withEnv }) => {
  if (process.platform !== 'win32') return
  await withEnv({ LOCALAPPDATA: 'C:\\local', SystemRoot: 'C:\\Windows' }, async () => {
    const realTimeout = globalThis.setTimeout, realInterval = globalThis.setInterval, realClear = globalThis.clearTimeout
    let timers = new Set()
    const fake = (fn, ms) => { const timer = { fn, ms, unref() {} }; timers.add(timer); return timer }
    const load = async (state = {}) => {
      timers = new Set()
      globalThis.mp = { settings: {}, log: [], installed: true, running: false, privateDir: false, ...state }
      return compile('src/main/magpie.ts', {
        plugins: [{ name: 'stubs', setup(build) {
          build.onResolve({ filter: /.*/ }, ({ path, importer }) => path in stubs && !importer.startsWith('stub:') ? { path, namespace: 'stub' } : undefined)
          build.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path }) => ({ contents: stubs[path], loader: 'js' }))
        } }]
      })
    }
    const during = async (fn) => {
      globalThis.setTimeout = fake; globalThis.setInterval = fake; globalThis.clearTimeout = (timer) => timers.delete(timer)
      try { return await fn() } finally { globalThis.setTimeout = realTimeout; globalThis.setInterval = realInterval; globalThis.clearTimeout = realClear }
    }
    const log = () => globalThis.mp.log.join(',')

    let magpie = await load()
    await during(() => magpie.resumeMagpieSync())
    ok(timers.size === 0 && log() === '', '默认关闭：装了 Magpie 也不同步、不清理')

    ok(await during(() => magpie.setMagpieSync(true)) === 'started' && log() === 'save-on,sync,spawn' && timers.size === 1, '开启：先记住再同步，启动 Magpie 并定时更新')
    globalThis.mp.log.length = 0
    ok(await during(() => magpie.setMagpieSync(false)) === 'off' && log() === 'save-off,remove' && timers.size === 0, '关闭：停掉定时并移除副本')

    magpie = await load({ settings: { magpieSync: true } })
    await during(() => magpie.resumeMagpieSync())
    ok(timers.size === 2 && log() === '', '已开启：重启后继续定时同步')

    magpie = await load({ installed: false })
    ok(await during(() => magpie.setMagpieSync(true)) === 'missing' && !globalThis.mp.settings.magpieSync && !log().includes('sync,'), '没装 Magpie 时不开启、不同步')

    for (const [state, label] of [[{ syncFails: true }, '同步'], [{ spawnFails: true }, '启动']]) {
      magpie = await load(state)
      ok(await during(() => magpie.setMagpieSync(true)) === 'failed' && !globalThis.mp.settings.magpieSync && log().endsWith('save-off,remove') && timers.size === 0, `${label}失败时退回关闭并清理`)
    }

    magpie = await load({ privateDir: true, running: true })
    ok(await during(() => magpie.setMagpieSync(true)) === 'running' && !globalThis.mp.settings.magpieSync && !log().includes('sync'), '便携版遇到已在运行的 Magpie 时不开启')

    let release
    magpie = await load({ syncGate: new Promise((done) => { release = done }) })
    const results = during(async () => {
      const both = [magpie.setMagpieSync(true), magpie.setMagpieSync(false)]
      release()
      return Promise.all(both)
    })
    ok((await results).join() === 'started,off' && log() === 'save-on,sync,spawn,save-off,remove' && timers.size === 0, '快速开关按顺序执行，最后不留副本')
  })
})
