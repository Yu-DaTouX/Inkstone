import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import vm from 'node:vm'
import { EventEmitter } from 'node:events'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const output = mkdtempSync(join(tmpdir(), 'yan-capability-boot-'))
const results = []
function load(path, mocks = {}) {
  const source = readFileSync(path, 'utf8').replaceAll('import.meta.url', JSON.stringify(import.meta.url))
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const exports = {}
  vm.runInNewContext(code, { exports, require: (name) => name in mocks ? mocks[name] : name.endsWith('/ui-lang') ? { pick: (zh) => zh } : name === './model-text' ? { asModelText: (run) => run() } : require(name), Buffer, process, console, AbortController, setTimeout, clearTimeout }, { filename: path })
  return exports
}
async function test(name, run) {
  try { await run(); results.push({ name, ok: true }) }
  catch (error) { results.push({ name, ok: false, error: error.stack }) }
}
const { CapabilityServer, CapabilityCommandError } = load('src/main/capability-server.ts')
for (const fail of [false, true]) await test(`capability stop aborts and suppresses late ${fail ? 'failure' : 'success'} after restart`, async () => {
  const opsDir = resolve(output, `ops-${Date.now()}-${fail}`)
  let complete
  let entered
  const started = new Promise((done) => { entered = done })
  let signal
  const service = new CapabilityServer({ opsDir, onlyCommands: ['fixture'], handlers: { run: async (_command, _params, _ctx, received) => {
    signal = received
    entered()
    return await new Promise((done, reject) => { complete = () => fail ? reject(new CapabilityCommandError('fixture', 'late', { late: true })) : done({ summary: {}, data: { late: true } }) })
  } } })
  let request
  try {
    const first = await service.start({ sessionId: 'a', projectId: 'p' })
    request = fetch(first.url, { method: 'POST', headers: { authorization: `Bearer ${first.token}` }, body: JSON.stringify({ apiVersion: 1, command: 'fixture', sessionId: 'a', projectId: 'p' }) }).then((res) => res.text()).catch(() => null)
    await started
    service.stop()
    const aborted = signal.aborted
    await service.start({ sessionId: 'b', projectId: 'p' })
    complete()
    await request
    await new Promise((done) => setImmediate(done))
    assert.equal(aborted, true)
    assert.equal(service.recentOps(50).length, 0)
    assert.deepEqual(readdirSync(opsDir), [])
  } finally { complete?.(); service.stop(); await request }
})
await test('capability active generation still persists successful and failed operations', async () => {
  const opsDir = resolve(output, `active-${Date.now()}`)
  const service = new CapabilityServer({ opsDir, onlyCommands: ['fixture'], handlers: { run: async (_command, params) => {
    if (params.fail) throw new CapabilityCommandError('fixture', 'expected', { failed: true })
    return { summary: { kind: 'fixture' }, data: { success: true } }
  } } })
  try {
    const { url, token } = await service.start({ sessionId: 'a', projectId: 'p' })
    for (const fail of [false, true]) {
      const response = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ apiVersion: 1, command: 'fixture', sessionId: 'a', projectId: 'p', params: { fail } }) })
      const result = await response.json()
      assert.equal(result.ok, !fail)
      assert.deepEqual(JSON.parse(readFileSync(result.resultFile, 'utf8')), fail ? { failed: true } : { success: true })
    }
    assert.equal(service.recentOps(50).length, 2)
    assert.equal(service.pending.size, 0)
  } finally { service.stop() }
})
const bootPaths = (overrides = {}) => ({ emulatorPath: () => 'fixture', emulatorEnv: () => ({}), avdMissingImage: () => null, emulatorLogPath: () => join(output, 'emulator.log'), ...overrides })
for (const code of ['ENOENT', 'EACCES', 'success']) await test(`android boot waits for ${code} and handles later error`, async () => {
  const child = new EventEmitter()
  let unrefs = 0
  child.unref = () => { unrefs++ }
  const cp = { ...require('node:child_process'), spawn: () => child }
  const { AndroidDeviceService } = load('src/main/android/android-devices.ts', { 'node:child_process': cp, './android-paths': bootPaths() })
  let settled = false
  const boot = new AndroidDeviceService(() => {}).boot('fixture', 20).then(() => { settled = true; return null }, (error) => { settled = true; return error })
  await Promise.resolve()
  const premature = settled
  if (code === 'success') child.emit('spawn')
  else child.emit('error', Object.assign(new Error(code), { code }))
  const error = await boot
  assert.equal(premature, false)
  assert.equal(error?.code ?? null, code === 'success' ? null : code)
  assert.equal(unrefs, code === 'success' ? 1 : 0)
  child.emit('error', new Error('late'))
})
await test('android boot reports an emulator that exits right after starting, with its log tail', async () => {
  const child = new EventEmitter()
  child.unref = () => { throw new Error('exited emulator must not be unref-ed as started') }
  const logPath = join(output, 'early-exit.log')
  const cp = { ...require('node:child_process'), spawn: () => { writeFileSync(logPath, 'INFO | starting\nPANIC: Broken AVD system path.\n'); return child } }
  const { AndroidDeviceService } = load('src/main/android/android-devices.ts', { 'node:child_process': cp, './android-paths': bootPaths({ emulatorLogPath: () => logPath }) })
  const boot = new AndroidDeviceService(() => {}).boot('fixture', 5000).then(() => null, (error) => error)
  await Promise.resolve()
  child.emit('spawn')
  child.emit('exit', 1, null)
  const error = await boot
  assert.match(error?.message ?? '', /退出码 1/)
  assert.match(error?.message ?? '', /PANIC: Broken AVD system path\./)
  child.emit('exit', 1, null)
})
await test('android boot refuses to spawn when the AVD system image is missing', async () => {
  let spawned = 0
  const cp = { ...require('node:child_process'), spawn: () => { spawned++; return new EventEmitter() } }
  const { AndroidDeviceService } = load('src/main/android/android-devices.ts', { 'node:child_process': cp, './android-paths': bootPaths({ avdMissingImage: () => 'C:/sdk/system-images/android-36/google_apis/x86_64' }) })
  const error = await new AndroidDeviceService(() => {}).boot('fixture').then(() => null, (cause) => cause)
  assert.match(error?.message ?? '', /系统镜像还没装/)
  assert.match(error?.message ?? '', /android-36/)
  assert.equal(spawned, 0)
})
rmSync(output, { recursive: true, force: true })
const failed = results.filter((result) => !result.ok)
for (const result of results) console.log(`${result.ok ? '✓' : '✗'} ${result.name}${result.ok ? '' : '\n' + result.error}`)
process.exitCode = failed.length ? 1 : 0
