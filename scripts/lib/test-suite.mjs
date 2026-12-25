import './test-isolate.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { testModulePlugin } from './test-module-stubs.mjs'
import { viteGlobShim } from './vite-glob-shim.mjs'

export const CJS_REQUIRE_BANNER = "import { createRequire as __inkstoneCreateRequire } from 'node:module'; const require = __inkstoneCreateRequire(import.meta.url);"

const DEFAULT_ELECTRON_EXPORTS = [
  'export const app = { getPath: () => process.env.YAN_DATA_DIR || process.env.YAN_USER_DATA || "", getName: () => "stub", getLocale: () => "zh-CN", getVersion: () => "0.0.0", isPackaged: false, whenReady: async () => undefined, on() {}, once() {}, quit() {} }',
  'export const BrowserWindow = class { static getAllWindows() { return [] } }',
  'export const shell = { openPath: async () => "", openExternal: async () => undefined, showItemInFolder() {} }',
  'export const dialog = { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showMessageBox: async () => ({ response: 1 }) }',
  'export const ipcMain = { handle() {}, on() {}, removeHandler() {} }',
  'export const safeStorage = { isEncryptionAvailable: () => false, encryptString: (v) => Buffer.from(String(v)), decryptString: (v) => Buffer.from(v).toString() }',
  'export const nativeImage = { createFromBuffer: () => ({ isEmpty: () => true, resize: () => ({}) }), createFromPath: () => ({ isEmpty: () => true }), createFromBitmap: () => ({}) }',
  'export const session = { defaultSession: { setPermissionRequestHandler() {}, webRequest: { onBeforeRequest() {} } }, fromPartition: () => ({ setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setProxy: async () => {}, resolveProxy: async () => "DIRECT" }) }',
  'export const protocol = { registerSchemesAsPrivileged() {}, handle() {} }',
  'export const globalShortcut = { register: () => true, unregister() {}, unregisterAll() {}, isRegistered: () => false }',
  'export const net = { fetch: async () => { throw new Error("unexpected network request") } }',
  'export const Notification = class { static isSupported() { return false } show() {} on() {} }',
  'export const clipboard = { readText: () => "", writeText() {} }',
  'export const Menu = { buildFromTemplate: (t) => t, setApplicationMenu() {}, getApplicationMenu: () => null }',
  'export const Tray = class { setToolTip() {} setContextMenu() {} on() {} destroy() {} }',
  'export const screen = { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 }), getAllDisplays: () => [], getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 }) }',
  'export default {}'
]

export function electronStub(customLines, namespace = 'electron-stub') {
  const contents = Array.isArray(customLines)
    ? customLines.join('\n')
    : typeof customLines === 'string'
      ? customLines
      : DEFAULT_ELECTRON_EXPORTS.join('\n')
  return testModulePlugin('electron-stub', {
    namespace,
    imports: [[/^electron$/, 'electron']],
    load: () => ({ loader: 'js', contents })
  })
}

export function buildTest(entry, outfile, options = {}) {
  const { electron, ...rest } = options
  const banner = { ...rest.banner, js: `${CJS_REQUIRE_BANNER}${rest.banner?.js ?? ''}` }
  const extraPlugins = electron ? [electronStub(electron === true ? undefined : electron)] : []
  const plugins = [...(rest.plugins ?? []), ...extraPlugins, viteGlobShim()]
  return build({
    ...(rest.stdin ? {} : { entryPoints: [entry] }),
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
    ...rest,
    plugins,
    banner
  })
}

export function deferred() {
  const { promise, resolve: release, reject } = Promise.withResolvers()
  return { promise, resolve: release, release, reject }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function waitFor(predicate, timeoutMs = 5000, intervalMs = 15) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await predicate()
    if (value) return value
    await sleep(intervalMs)
  }
  return await predicate()
}

export function installDomGlobals(overrides = {}) {
  const storage = new Map()
  const localStorage = {
    getItem: (k) => (storage.has(String(k)) ? storage.get(String(k)) : null),
    setItem: (k, v) => { storage.set(String(k), String(v)) },
    removeItem: (k) => { storage.delete(String(k)) },
    clear: () => { storage.clear() }
  }
  const prev = {
    window: globalThis.window,
    localStorage: globalThis.localStorage,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame
  }
  globalThis.localStorage = localStorage
  globalThis.requestAnimationFrame = overrides.requestAnimationFrame ?? ((fn) => { fn(Date.now()); return 0 })
  globalThis.cancelAnimationFrame = overrides.cancelAnimationFrame ?? (() => {})
  globalThis.window = { localStorage, ...(overrides.window ?? {}) }
  return {
    storage,
    restore() {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete globalThis[k]
        else globalThis[k] = v
      }
    }
  }
}

export async function initGitRepo(dir, files = {}, { commit = true, branch } = {}) {
  await mkdir(dir, { recursive: true })
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(dir, '.no-global-gitconfig'),
    GIT_AUTHOR_NAME: 'yan-test',
    GIT_AUTHOR_EMAIL: 'yan-test@example.com',
    GIT_COMMITTER_NAME: 'yan-test',
    GIT_COMMITTER_EMAIL: 'yan-test@example.com'
  }
  const git = (args) => execFileSync('git', args, { cwd: dir, env, windowsHide: true, encoding: 'utf8' })
  git(branch ? ['init', '-q', '-b', branch] : ['init', '-q'])
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel)
    await mkdir(dirname(full), { recursive: true })
    await writeFile(full, content)
  }
  if (commit && Object.keys(files).length > 0) {
    git(['add', '-A'])
    git(['commit', '-q', '-m', 'init'])
  }
  return { dir, git, env }
}

export async function runSuite(url, run) {
  if (!process.argv[1] || pathToFileURL(resolve(process.argv[1])).href !== url) return
  let checks = 0
  const dirs = []
  const cache = new Map()
  let importSeq = 0
  const ok = (condition, label, detail = '') => {
    assert.ok(condition, detail ? `${label}: ${detail}` : label)
    checks++
    console.log(`  ✓ ${label}`)
  }
  const tempDir = async (prefix = 'inkstone-t-') => {
    const dir = await mkdtemp(join(tmpdir(), prefix))
    dirs.push(dir)
    return dir
  }
  const withEnv = async (overrides, fn) => {
    const saved = {}
    for (const key of Object.keys(overrides)) saved[key] = Object.hasOwn(process.env, key) ? process.env[key] : undefined
    for (const [key, val] of Object.entries(overrides)) {
      if (val === undefined) delete process.env[key]
      else process.env[key] = val
    }
    try {
      return await fn()
    } finally {
      for (const [key, val] of Object.entries(saved)) {
        if (val === undefined) delete process.env[key]
        else process.env[key] = val
      }
    }
  }
  const compile = async (entry, options) => {
    const optKeys = options ? Object.keys(options) : []
    const cacheable =
      typeof entry === 'string' &&
      optKeys.every((k) => k === 'packages' || k === 'electron' || k === 'external') &&
      (options?.electron === undefined || typeof options.electron === 'boolean')
    const key = cacheable
      ? `${entry}::${options?.packages ?? ''}::${options?.electron ?? ''}::${(options?.external ?? []).join(',')}`
      : null
    let outfile = key ? cache.get(key) : null
    if (!outfile) {
      const dir = await mkdtemp(resolve('node_modules/.inkstone-test-build-'))
      dirs.push(dir)
      outfile = join(dir, 'module.mjs')
      await buildTest(entry, outfile, options)
      if (key) cache.set(key, outfile)
    }
    return await import(`${pathToFileURL(outfile).href}?i=${++importSeq}`)
  }
  const compileInline = (contents, options = {}) =>
    compile(null, { ...options, stdin: { contents, resolveDir: process.cwd(), loader: 'ts', ...(options.stdin ?? {}) } })
  try {
    await run(ok, compile, { tempDir, withEnv, compileInline })
    assert.ok(checks > 0, '没有执行任何断言')
    console.log(`${checks}/${checks} 通过`)
  } finally {
    await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })))
  }
}
