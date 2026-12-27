import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rename, writeFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const root = await mkdtemp(join(tmpdir(), 'inkstone-bundled-plugins-'))
const env = { ...process.env }
let plugins, server, upgradeHost
let checks = 0
const noScan = async () => []
const ok = (value, message) => { assert.ok(value, message); checks++ }
try {
  const bundle = join(root, 'host.mjs')
  await build({ stdin: { contents: "export * from './src/main/bundled-plugins.ts'; export { CapabilityServer } from './src/main/capability-server.ts'", resolveDir: process.cwd(), sourcefile: 'plugin-interface.ts' }, outfile: bundle, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  const { BundledPlugins, CapabilityServer, pluginEnvironment, pluginConfiguredEnvironment, pluginRunEvent } = await import(pathToFileURL(bundle).href)
  const clean = pluginEnvironment({ PATH: 'fixture', OPENAI_API_KEY: 'secret', YAN_REMOTE_TOKEN: 'secret', NODE_OPTIONS: '--require unsafe' })
  assert.deepEqual(clean, { PATH: 'fixture' }); checks++
  assert.deepEqual(pluginConfiguredEnvironment(['YAN_COMFYUI_DIR', 'YAN_REMOTE_TOKEN', 'NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE'], { YAN_COMFYUI_DIR: 'fixture', YAN_REMOTE_TOKEN: 'secret', NODE_OPTIONS: 'inject', ELECTRON_RUN_AS_NODE: '1' }), { YAN_COMFYUI_DIR: 'fixture' }); checks++
  const event = pluginRunEvent({ upsert: [{ runId: 'r1', sessionId: 's1', kind: 'session', prompt: 'secret', phase: { kind: 'needs-you', request: { id: 'a', summary: 'secret', arguments: 'secret' } } }], remove: [] })
  ok(!JSON.stringify(event).includes('secret'), 'run subscription excludes text, approval details and tool arguments')
  const sources = join(root, 'sources'), source = join(sources, 'fixture'), dataDir = join(root, 'data')
  await mkdir(join(source, 'skills', 'fixture'), { recursive: true }); await mkdir(dataDir)
  await writeFile(join(source, 'inkstone-plugin.json'), JSON.stringify({ id: 'fixture', version: '1', process: 'plugin.mjs', extension: 'extension.mjs', skills: ['fixture'], capabilities: ['runs', 'text.complete', 'window.show'], publicActions: ['echo', 'hang'], commands: { 'fixture.echo': 'echo' } }))
  await writeFile(join(source, 'extension.mjs'), 'export default function() {}')
  await writeFile(join(source, 'skills', 'fixture', 'SKILL.md'), 'fixture')
  await writeFile(join(source, 'plugin.mjs'), `
let event
let seq = 0
const pending = new Map()
function capability(capability, params) {
  return new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); process.send({ type: 'capability', id, capability, params }) })
}
process.on('message', async message => {
  if (message.type === 'event') event = message.payload
  if (message.type === 'capability-result') {
    const p = pending.get(message.id); if (p) { pending.delete(message.id); if (message.error) p.reject(new Error(message.error)); else p.resolve(message.value) }
  }
  if (message.type !== 'request') return
  try {
    let value
    if (message.action === 'hang') return
    else if (message.action === 'status') value = { installed: true, event }
    else if (message.action === 'echo') value = message.params
    else if (message.action === 'environment') value = { secret: process.env.OPENAI_API_KEY, remote: process.env.YAN_REMOTE_TOKEN }
    else if (message.action === 'complete') value = await capability('text.complete', { model: 'fixture/model', system: '', prompt: 'hi' })
    else if (message.action === 'denied') value = await capability('secrets.read', {})
    else if (message.action === 'window') value = await capability('window.show', {})
    else throw new Error('unknown')
    process.send({ type: 'response', id: message.id, value })
  } catch (error) { process.send({ type: 'response', id: message.id, error: error.message }) }
})
process.on('disconnect', () => process.exit(0))
process.send({ type: 'ready' })
`)
  process.env.OPENAI_API_KEY = 'fixture-secret'
  process.env.YAN_REMOTE_TOKEN = 'fixture-remote-token'
  let shown = 0, completions = 0
  plugins = new BundledPlugins({ sources: [join(root, 'missing'), sources], dataDir, runtime: process.execPath, complete: async (model, system, prompt) => { completions++; assert.equal(model, 'fixture/model'); return prompt + '-done' }, showWindow: () => { shown++ } })
  assert.deepEqual(plugins.extensionPaths(), []); checks++
  ok(!(await plugins.action('../outside', 'install')).ok, 'reject traversal plugin identifiers')
  ok(!(await plugins.action('unknown', 'install')).ok, 'reject unknown source')
  ok((await plugins.action('fixture', 'status')).installed === false, 'status does not execute uninstalled plugins')
  ok((await plugins.action('fixture', 'install')).ok, 'copy and start a bundled plugin')
  ok(plugins.extensionPaths().length === 1 && plugins.skillPaths().length === 1, 'generic pi extension and skill discovery')
  assert.deepEqual(await plugins.invoke('fixture', 'environment'), {}); checks++
  assert.deepEqual(await plugins.invoke('fixture', 'echo', { hello: 1 }), { hello: 1 }); checks++
  ok(await plugins.invoke('fixture', 'complete') === 'hi-done' && completions === 1, 'scoped text completion works without exporting credentials')
  await assert.rejects(plugins.invoke('fixture', 'denied'), /未授权/); checks++
  await plugins.invoke('fixture', 'window'); ok(shown === 1, 'declared window capability')
  await assert.rejects(plugins.command('plugin.invoke', { plugin: 'fixture', action: 'complete' }, { cwd: resolve(root) }), /没有公开/); checks++
  const result = await plugins.command('fixture.echo', { value: 1 }, { cwd: resolve(root) })
  ok(result.data.input.value === 1 && result.data.context.cwd === resolve(root), 'legacy aliases resolve through manifests with host-owned context')
  let hostCalls = 0
  server = new CapabilityServer({ opsDir: join(root, 'ops'), handlers: { run: (command, params, _context, signal) => {
    hostCalls++
    return plugins.command(command, params, { cwd: resolve(root) }, signal)
  } } })
  const endpoint = await server.start({ sessionId: 'session', projectId: 'project' })
  const post = (token, sessionId = 'session') => fetch(endpoint.url, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ apiVersion: 1, sessionId, projectId: 'project', command: 'plugin.invoke', params: { plugin: 'fixture', action: 'echo', input: { probe: true } } })
  })
  ok((await post('wrong-token')).status === 401, 'plugin API rejects wrong token')
  ok((await post(endpoint.token, 'other-session')).status === 403, 'plugin API rejects a foreign session')
  ok(hostCalls === 0, 'invalid identity never reaches plugin execution')
  const response = await (await post(endpoint.token)).json()
  const apiResult = JSON.parse(await readFile(response.resultFile, 'utf8'))
  ok(response.ok && apiResult.input.probe === true && apiResult.context.cwd === resolve(root) && hostCalls === 1, 'authenticated capability API reaches the plugin using host-owned project context')
  server.stop()
  const cancel = new AbortController()
  const hang = plugins.command('plugin.invoke', { plugin: 'fixture', action: 'hang' }, { cwd: resolve(root) }, cancel.signal)
  const rejected = assert.rejects(hang, /取消/)
  cancel.abort(); await rejected; checks++
  plugins.publishRuns({ upsert: [{ runId: 'r1', sessionId: 's1', kind: 'session', text: 'private', phase: { kind: 'done' } }], remove: [] })
  const status = await plugins.invoke('fixture', 'status')
  ok(status.event.upsert[0].runId === 'r1' && !JSON.stringify(status.event).includes('private'), 'process receives redacted events')
  const userFile = join(dataDir, 'plugins', 'fixture', 'user-data.json')
  await writeFile(userFile, 'keep')
  ok((await plugins.action('fixture', 'install')).ok && await readFile(userFile, 'utf8') === 'keep', 'updates preserve user data')
  ok((await plugins.action('fixture', 'remove')).ok && await readFile(userFile, 'utf8') === 'keep', 'removal preserves user data')
  ok(plugins.extensionPaths().length === 0 && !existsSync(join(dataDir, 'plugins', 'fixture', 'plugin')), 'removal unregisters code, extension and skill')
  await mkdir(join(dataDir, 'plugins', 'fixture', 'plugin'))
  await writeFile(join(dataDir, 'plugins', 'fixture', 'plugin', 'unowned'), 'keep')
  ok(!(await plugins.action('fixture', 'install')).ok, 'unowned installation directory is not overwritten')

  const proxied = join(sources, 'proxied')
  await mkdir(proxied)
  await writeFile(join(proxied, 'inkstone-plugin.json'), JSON.stringify({ id: 'proxied', version: '1', process: 'plugin.mjs', capabilities: ['system.proxy'] }))
  await writeFile(join(proxied, 'plugin.mjs'), `
process.on('message', message => {
  if (message.type === 'request') process.send({ type: 'response', id: message.id, value: { pid: process.pid, proxy: process.env.HTTPS_PROXY ?? null } })
})
process.on('disconnect', () => process.exit(0))
process.send({ type: 'ready' })
`)
  const proxyHost = () => new BundledPlugins({ sources: [sources], dataDir, runtime: process.execPath, complete: async () => '', showWindow: () => undefined, proxyEnvironment: async () => ({ HTTPS_PROXY: 'http://127.0.0.1:9' }) })
  const installer = proxyHost()
  ok((await installer.action('proxied', 'install')).ok && installer.installed('proxied') && !installer.installed('fixture'), 'installed() reflects the install marker')
  installer.close()
  const fresh = proxyHost()
  const [first, second] = await Promise.all([fresh.invoke('proxied', 'probe'), fresh.invoke('proxied', 'probe')])
  ok(first.pid === second.pid, 'concurrent first calls share one plugin process')
  ok(first.proxy === 'http://127.0.0.1:9', 'plugins declaring system.proxy receive the system proxy')
  const connection = fresh.connections.get('proxied')
  const send = connection.child.send
  connection.child.send = () => { throw new Error('fixture IPC write failure') }
  try {
    const error = await fresh.invoke('proxied', 'probe').then(() => null, (reason) => reason)
    ok(error?.message === 'fixture IPC write failure' && connection.pending.size === 0, '同步 IPC 写入失败传播原错误且不留待处理记录或计时器')

    const abort = new AbortController()
    let sent
    const sending = new Promise((resolve) => { sent = resolve })
    connection.child.send = (message) => {
      if (message.type === 'cancel-request') throw new Error('fixture cancel write failure')
      sent()
    }
    const cancelled = fresh.invoke('proxied', 'probe', undefined, abort.signal).then(() => null, (reason) => reason)
    await sending
    abort.abort()
    const abortError = await cancelled
    ok(/已取消|Cancelled/.test(abortError?.message ?? '') && connection.pending.size === 0, '取消通知写入失败也返回取消并清理待处理请求')
  } finally {
    connection.child.send = send
    await fresh.close()
  }
  const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
  ok(!alive(first.pid), 'close() 返回 Promise，resolve 时插件进程已结束')

  const upgradeSource = join(sources, 'upgrade')
  await mkdir(upgradeSource)
  const writeUpgrade = async (version, setup) => {
    await writeFile(join(upgradeSource, 'inkstone-plugin.json'), JSON.stringify({ id: 'upgrade', version, process: `plugin-${version}.mjs`, extension: `extension-${version}.mjs`, setup: 'setup', publicActions: [], capabilities: version === 'v1' ? ['runs'] : [] }))
    await writeFile(join(upgradeSource, 'version.txt'), version)
    await writeFile(join(upgradeSource, `extension-${version}.mjs`), 'export default () => {}')
    await writeFile(join(upgradeSource, `plugin-${version}.mjs`), `
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const version = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'version.txt'), 'utf8')
let gotRun = false
process.on('message', message => {
  if (message.type === 'event' && message.channel === 'runs') gotRun = true
  if (message.type !== 'request') return
  if (message.action === 'setup') {
    ${setup}
  }
  process.send({ type: 'response', id: message.id, value: message.action === 'status' ? { version, pid: process.pid, gotRun } : { ok: true } })
})
process.on('disconnect', () => process.exit(0))
process.send({ type: 'ready' })
`)
  }
  upgradeHost = new BundledPlugins({ sources: [sources], dataDir, runtime: process.execPath, complete: async () => '', showWindow: () => undefined, listProcesses: noScan })
  const installedVersion = async () => (await readFile(join(dataDir, 'plugins', 'upgrade', 'plugin', 'version.txt'), 'utf8'))
  const leftovers = async () => (await import('node:fs/promises')).readdir(join(dataDir, 'plugins', 'upgrade')).then(names => names.filter(name => /\.(old|new)$/.test(name)))
  await writeUpgrade('v1', '')
  const installV1 = await upgradeHost.action('upgrade', 'install')
  ok(installV1.ok && installV1.status.version === 'v1', '升级基线：v1 安装成功')
  const pidV1 = installV1.status.pid

  await writeUpgrade('v2', "process.send({ type: 'response', id: message.id, value: { ok: false, error: 'setup refused' } }); return")
  const refused = await upgradeHost.action('upgrade', 'install')
  ok(!refused.ok && refused.installed === true && /setup refused/.test(refused.error), '升级 setup 返回失败：报告失败并带原因', refused.error)
  ok(await installedVersion() === 'v1' && (await leftovers()).length === 0, '升级 setup 失败：旧版本目录恢复，没有残留 .old/.new')
  upgradeHost.publishRuns({ upsert: [], remove: [] })
  const afterRefused = await upgradeHost.invoke('upgrade', 'status')
  ok(afterRefused.gotRun === false, '回滚恢复旧入口但不恢复随包清单已撤销的能力')
  ok(afterRefused.version === 'v1' && afterRefused.pid !== pidV1, '升级 setup 失败：旧版本进程已重启并可调用')
  ok(upgradeHost.extensionPaths().some(path => path.endsWith('extension-v1.mjs')), '回滚后使用已安装旧版的扩展入口，而不是新版清单里的路径')
  await upgradeHost.close()
  upgradeHost = new BundledPlugins({ sources: [sources], dataDir, runtime: process.execPath, complete: async () => '', showWindow: () => undefined, listProcesses: noScan })
  await upgradeHost.startInstalled()
  ok((await upgradeHost.action('upgrade', 'status')).status?.version === 'v1', '重启插件宿主后仍能启动旧版不同文件名的插件进程')

  await writeUpgrade('v3', "console.error('setup exploded: missing dependency'); process.exit(3)")
  const crashed = await upgradeHost.action('upgrade', 'install')
  ok(!crashed.ok && /setup exploded: missing dependency/.test(crashed.error) && /已退出|exited/.test(crashed.error), '升级时插件进程崩溃：错误里附带 stderr 尾部', crashed.error)
  ok(await installedVersion() === 'v1' && (await leftovers()).length === 0, '升级时插件进程崩溃：恢复旧版本')
  ok((await upgradeHost.invoke('upgrade', 'status')).version === 'v1', '升级时插件进程崩溃：旧进程重启')

  await writeUpgrade('v4', '')
  const upgraded = await upgradeHost.action('upgrade', 'install')
  ok(upgraded.ok && upgraded.status.version === 'v4' && await installedVersion() === 'v4' && (await leftovers()).length === 0, '升级成功：新版本生效，旧版本目录删除')

  {
    const removed = []
    let failOld = false
    await upgradeHost.close()
    const spyHost = new BundledPlugins({
      sources: [sources], dataDir, runtime: process.execPath, complete: async () => '', showWindow: () => undefined, listProcesses: noScan,
      remove: async (target, options) => {
        removed.push({ target, options })
        if (failOld && /\.old$/.test(target)) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
        return rm(target, options)
      }
    })
    const warn = console.warn
    const warned = []
    console.warn = (...args) => { warned.push(args.map(String).join(' ')) }
    try {
      await writeUpgrade('v5', "process.send({ type: 'response', id: message.id, value: { ok: false, error: 'setup refused' } }); return")
      const refusedAgain = await spyHost.action('upgrade', 'install')
      ok(!refusedAgain.ok && await installedVersion() === 'v4' && (await leftovers()).length === 0, '回滚后恢复旧版本且没有残留')
      ok(removed.length > 0 && removed.every(item => item.options.maxRetries >= 1 && item.options.retryDelay > 0), '回滚与暂存目录清理的删除都带 maxRetries/retryDelay')

      removed.length = 0
      failOld = true
      await writeUpgrade('v6', '')
      const cleanupFailed = await spyHost.action('upgrade', 'install')
      ok(cleanupFailed.ok === true && cleanupFailed.status.version === 'v6' && await installedVersion() === 'v6', '成功路径上旧版本目录清理失败：只记日志，仍报升级成功')
      ok(removed.some(item => /\.old$/.test(item.target) && item.options.maxRetries >= 1), '成功路径清理旧目录也带重试参数')
      ok(warned.some(line => line.includes('upgrade')), '清理失败写了日志')
      ok((await leftovers()).length === 1, '清理失败留下 .old 等下次启动处理')
      failOld = false
    } finally {
      console.warn = warn
    }
    await spyHost.close()

    const upgradeDir = join(dataDir, 'plugins', 'upgrade')
    const uuid = (n) => `${String(n).repeat(8)}-${String(n).repeat(4)}-${String(n).repeat(4)}-${String(n).repeat(4)}-${String(n).repeat(12)}`
    await mkdir(join(upgradeDir, `plugin.${uuid(2)}.new`))
    await mkdir(join(upgradeDir, 'plugin.keep-me.old'))
    const proxiedDir = join(dataDir, 'plugins', 'proxied')
    await rename(join(proxiedDir, 'plugin'), join(proxiedDir, `plugin.${uuid(3)}.old`))
    const uninstalledDir = join(dataDir, 'plugins', 'uninstalled')
    await mkdir(join(uninstalledDir, `plugin.${uuid(6)}.old`), { recursive: true })
    await writeFile(join(uninstalledDir, '.uninstalled'), '')
    const restarted = new BundledPlugins({ sources: [sources], dataDir, runtime: process.execPath, complete: async () => '', showWindow: () => undefined, listProcesses: noScan })
    ok(!restarted.installed('proxied'), '模拟中断：目标目录缺失、旧版本留在 .old')
    await restarted.startInstalled()
    ok((await leftovers()).join() === 'plugin.keep-me.old', '启动时清掉带 uuid 的残留 .old/.new')
    ok(existsSync(join(upgradeDir, 'plugin.keep-me.old')) && await installedVersion() === 'v6', '名字不符的目录与现行版本不动')
    await rm(join(upgradeDir, 'plugin.keep-me.old'), { recursive: true, force: true })
    ok(restarted.installed('proxied') && (await readdir(proxiedDir)).every(name => !/\.(old|new)$/.test(name)), '升级中断或回滚失败（目标缺失、只剩 .old）时把 .old 还原，而不是删掉唯一一份')
    ok(!existsSync(join(uninstalledDir, 'plugin')) && (await readdir(uninstalledDir)).every(name => !/\.old$/.test(name)), '卸载标记在时不还原残留的 .old，卸掉的插件不会复活')

    await mkdir(join(upgradeDir, `plugin.${uuid(4)}.old`))
    ok((await restarted.action('upgrade', 'remove')).ok && (await leftovers()).length === 0, '移除插件时一并清理残留的 .old/.new，不会被之后的还原复活')
    await restarted.close()
  }

  {
    const data = join(root, 'closing-data')
    await mkdir(data)
    let enteredRollback
    let finishRollback
    const rollbackStarted = new Promise((resolve) => { enteredRollback = resolve })
    const rollbackGate = new Promise((resolve) => { finishRollback = resolve })
    const target = join(data, 'plugins', 'upgrade', 'plugin')
    const host = new BundledPlugins({
      sources: [sources], dataDir: data, runtime: process.execPath, complete: async () => '', showWindow: () => undefined, listProcesses: noScan,
      remove: async (path, options) => {
        if (path === target) { enteredRollback(); await rollbackGate }
        return rm(path, options)
      }
    })
    try {
      await writeUpgrade('close-base', '')
      ok((await host.action('upgrade', 'install')).ok, '关闭期间回滚：建立旧版基线')
      await writeUpgrade('close-fail', "process.send({ type: 'response', id: message.id, value: { ok: false, error: 'setup refused' } }); return")
      const updating = host.action('upgrade', 'install')
      await rollbackStarted
      const closing = host.close()
      const duplicate = host.close()
      const prematurely = await Promise.race([closing.then(() => true), duplicate.then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), 60))])
      finishRollback()
      await Promise.all([closing, duplicate])
      ok(!(await updating).ok && await readFile(join(target, 'version.txt'), 'utf8') === 'close-base', '关闭后旧版本已恢复')
      ok(!prematurely, '插件宿主关闭不能早于在途回滚完成')
      ok(closing === duplicate, '并发关闭共用一次断开与回滚收尾')
    } finally {
      finishRollback()
      await host.close()
    }
  }

  {
    const lazy = join(sources, 'lazy')
    await mkdir(lazy)
    const pidFile = join(root, 'lazy.pid')
    await writeFile(join(lazy, 'inkstone-plugin.json'), JSON.stringify({ id: 'lazy', version: '1', process: 'plugin.mjs' }))
    await writeFile(join(lazy, 'plugin.mjs'), `
import { writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))
process.on('message', message => { if (message.type === 'request') process.send({ type: 'response', id: message.id, value: {} }) })
process.on('disconnect', () => process.exit(0))
setTimeout(() => process.send({ type: 'ready' }), 20000)
`)
    const lazyHost = new BundledPlugins({ sources: [sources], dataDir, runtime: process.execPath, complete: async () => '', showWindow: () => undefined, listProcesses: noScan })
    const lazyRoot = join(dataDir, 'plugins', 'lazy', 'plugin')
    await mkdir(lazyRoot, { recursive: true })
    await writeFile(join(lazyRoot, 'plugin.mjs'), await readFile(join(lazy, 'plugin.mjs'), 'utf8'))
    await writeFile(join(lazyRoot, 'inkstone-plugin.json'), await readFile(join(lazy, 'inkstone-plugin.json'), 'utf8'))
    await writeFile(join(lazyRoot, '.installed-by-inkstone'), 'lazy')
    const calling = lazyHost.invoke('lazy', 'ping').then(() => 'resolved', (error) => String(error.message))
    for (let i = 0; i < 100 && !existsSync(pidFile); i++) await new Promise(resolve => setTimeout(resolve, 50))
    ok(existsSync(pidFile), '慢启动插件进程已拉起但还没就绪')
    const lazyPid = Number(await readFile(pidFile, 'utf8'))
    const started = Date.now()
    await lazyHost.close()
    ok(Date.now() - started < 15000 && !alive(lazyPid), 'close() 会等待并结束 connecting 中的插件，不留进程、不等 60 秒启动超时')
    ok(/已退出|exited|关闭|closed/.test(await calling), '启动中的调用随关闭而失败')
  }

  {
    for (const reused of [false, true]) {
      const killed = []
      let scans = 0
      let helper
      const host = new BundledPlugins({
        sources: [sources], dataDir, runtime: process.execPath, complete: async () => '', showWindow: () => undefined, platform: 'win32',
        listProcesses: async () => { scans++; return helper ? [{ pid: livePid, ppid: 1, created: '5' }, { pid: helper.pid, ppid: livePid, created: reused && scans > 1 ? '7' : '6' }, { pid: 999999, ppid: livePid, created: '3' }] : [] },
        killTree: async (pid) => { killed.push(pid); try { process.kill(pid) } catch {} }
      })
      let livePid = 0
      const info = await host.invoke('proxied', 'probe')
      livePid = info.pid
      const { spawn } = await import('node:child_process')
      helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
      helper.unref()
      await host.close()
      await new Promise(resolve => setTimeout(resolve, 200))
      if (reused) ok(killed.length === 0 && alive(helper.pid), '创建时间对不上（PID 被复用）时不误杀')
      else ok(killed.join() === String(helper.pid) && !alive(helper.pid), '插件正常退出后，关闭前记下的孙进程仍活着则结束')
      try { process.kill(helper.pid) } catch {}
    }
  }

  if (process.platform === 'win32') {
    const detached = join(sources, 'detached')
    await mkdir(detached)
    await writeFile(join(detached, 'inkstone-plugin.json'), JSON.stringify({ id: 'detached', version: '1', process: 'plugin.mjs' }))
    await writeFile(join(detached, 'plugin.mjs'), `
import { spawn } from 'node:child_process'
process.on('message', message => {
  if (message.type !== 'request') return
  const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
  grandchild.unref()
  process.send({ type: 'response', id: message.id, value: { grandchild: grandchild.pid, pid: process.pid } })
})
process.on('disconnect', () => process.exit(0))
process.send({ type: 'ready' })
`)
    const detachedHost = new BundledPlugins({ sources: [sources], dataDir, runtime: process.execPath, complete: async () => '', showWindow: () => undefined })
    ok((await detachedHost.action('detached', 'install')).ok, '脱离父进程的孙进程：安装成功')
    const spawned = await detachedHost.invoke('detached', 'spawn')
    await new Promise(resolve => setTimeout(resolve, 300))
    ok(alive(spawned.grandchild), '脱离父进程的孙进程基线：存活')
    await detachedHost.close()
    await new Promise(resolve => setTimeout(resolve, 500))
    ok(!alive(spawned.pid) && !alive(spawned.grandchild), '插件正常退出后，win32 上也结束它留下的孙进程')
  }

  if (process.platform === 'win32') {
    const orphan = join(sources, 'orphan')
    await mkdir(orphan)
    await writeFile(join(orphan, 'inkstone-plugin.json'), JSON.stringify({ id: 'orphan', version: '1', process: 'plugin.mjs' }))
    await writeFile(join(orphan, 'plugin.mjs'), `
import { spawn } from 'node:child_process'
process.on('message', message => {
  if (message.type !== 'request') return
  if (message.action !== 'orphan') { process.send({ type: 'response', id: message.id, value: {} }); return }
  const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  process.send({ type: 'response', id: message.id, value: { grandchild: grandchild.pid, pid: process.pid } })
  setTimeout(() => process.disconnect(), 100)
})
process.send({ type: 'ready' })
`)
    const orphanHost = new BundledPlugins({ sources: [sources], dataDir, runtime: process.execPath, complete: async () => '', showWindow: () => undefined, listProcesses: noScan })
    ok((await orphanHost.action('orphan', 'install')).ok, '进程树基线：安装成功')
    const spawned = await orphanHost.invoke('orphan', 'orphan')
    await new Promise(resolve => setTimeout(resolve, 600))
    ok(alive(spawned.pid) && alive(spawned.grandchild), '进程树基线：插件已断开 IPC 但进程与子进程都还在')
    await orphanHost.close()
    await new Promise(resolve => setTimeout(resolve, 300))
    ok(!alive(spawned.pid) && !alive(spawned.grandchild), 'IPC 已断开的插件被关闭时在 win32 上结束整棵进程树')
  }
  {
    const lazyPlugin = join(sources, 'lazy-idle')
    await mkdir(lazyPlugin)
    await writeFile(join(lazyPlugin, 'inkstone-plugin.json'), JSON.stringify({ id: 'lazy-idle', version: '1', process: 'plugin.mjs', startup: 'lazy', idleTimeoutMs: 1000 }))
    await writeFile(join(lazyPlugin, 'plugin.mjs'), `
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
writeFileSync(join(process.env.INKSTONE_PLUGIN_DATA, 'booted.txt'), String(process.pid), 'utf8')
process.on('message', message => {
  if (message.type === 'request') process.send({ type: 'response', id: message.id, value: { pid: process.pid } })
})
process.on('disconnect', () => process.exit(0))
process.send({ type: 'ready' })
`)
    const lazyHost = new BundledPlugins({ sources: [sources], dataDir, runtime: process.execPath, complete: async () => '', showWindow: () => undefined, listProcesses: noScan })
    ok((await lazyHost.action('lazy-idle', 'install')).ok, '按需插件安装成功')
    await lazyHost.close()
    await rm(join(dataDir, 'plugins', 'lazy-idle', 'booted.txt'), { force: true })
    const restarted = new BundledPlugins({ sources: [sources], dataDir, runtime: process.execPath, complete: async () => '', showWindow: () => undefined, listProcesses: noScan })
    try {
      await restarted.startInstalled()
      ok(!existsSync(join(dataDir, 'plugins', 'lazy-idle', 'booted.txt')), 'startup=lazy 插件在 startInstalled 阶段不预启动进程')
      const reply = await restarted.invoke('lazy-idle', 'status')
      ok(typeof reply.pid === 'number' && existsSync(join(dataDir, 'plugins', 'lazy-idle', 'booted.txt')), 'startup=lazy 插件在首次 invoke 时按需启动')
      await new Promise(resolve => setTimeout(resolve, 1400))
      ok(!alive(reply.pid), '配置 idleTimeoutMs 的插件在空闲超时后自动退出释放内存')

      const prior = await restarted.invoke('lazy-idle', 'status')
      let releaseScan
      const scanned = new Promise(resolve => {
        restarted.trackDescendants = () => new Promise(finish => {
          releaseScan = () => finish([])
          resolve()
        })
      })
      await Promise.race([scanned, new Promise(resolve => setTimeout(resolve, 2000))])
      delete restarted.trackDescendants
      ok(!!releaseScan, '空闲关闭开始扫描')
      const request = restarted.invoke('lazy-idle', 'status')
      await new Promise(resolve => setTimeout(resolve, 100))
      releaseScan()
      const next = await request
      ok(next.pid !== prior.pid && alive(next.pid), '扫描期间的请求由新连接处理，不再发给即将关闭的旧进程')
    } finally {
      await restarted.close()
    }
  }
  {
    const busyPlugin = join(sources, 'busy-idle')
    await mkdir(busyPlugin)
    await writeFile(join(busyPlugin, 'inkstone-plugin.json'), JSON.stringify({ id: 'busy-idle', version: '1', process: 'plugin.mjs', startup: 'lazy', idleTimeoutMs: 1000 }))
    await writeFile(join(busyPlugin, 'plugin.mjs'), `
let beat
process.on('message', message => {
  if (message.type !== 'request') return
  if (message.action === 'start') {
    process.send({ type: 'busy', busy: true })
    beat = setInterval(() => process.send({ type: 'busy', busy: true }), 200)
  } else if (message.action === 'finish') {
    clearInterval(beat)
    process.send({ type: 'busy', busy: false })
  }
  process.send({ type: 'response', id: message.id, value: { pid: process.pid } })
})
process.on('disconnect', () => process.exit(0))
process.send({ type: 'ready' })
`)
    const busyHost = new BundledPlugins({ sources: [sources], dataDir, runtime: process.execPath, complete: async () => '', showWindow: () => undefined, listProcesses: noScan })
    const busyInstall = await busyHost.action('busy-idle', 'install')
    ok(busyInstall.ok, '忙碌申报插件安装成功' + JSON.stringify(busyInstall))
    try {
      const started = await busyHost.invoke('busy-idle', 'start')
      await new Promise(resolve => setTimeout(resolve, 2200))
      ok(alive(started.pid), '插件申报忙碌并持续心跳时，超过 idleTimeoutMs 也不被回收')
      await busyHost.invoke('busy-idle', 'finish')
      await new Promise(resolve => setTimeout(resolve, 2200))
      ok(!alive(started.pid), '插件结束忙碌后恢复空闲回收')
    } finally {
      await busyHost.close()
    }
  }
  {
    const { isNewerVersion } = await import(pathToFileURL(bundle).href)
    ok(isNewerVersion('1.1.0', '1.0.0') && isNewerVersion('1.10.0', '1.9.9') && !isNewerVersion('1.0.0', '1.1.0') && !isNewerVersion('1.0.0', '1.0.0'), '版本号按数字段比较')
    ok(!isNewerVersion('2', '1') && !isNewerVersion('1.1.0-beta', '1.0.0') && !isNewerVersion('1.1.0', undefined), '非 x.y.z 的版本号不触发自动升级')
    // 独立的来源与数据目录：前面用例装过的插件不跟着每次启动
    const autoSources = join(root, 'auto-sources'), autoData = join(root, 'auto-data')
    const auto = join(autoSources, 'auto-up')
    await mkdir(auto, { recursive: true }); await mkdir(autoData)
    const manifest = (version, extra = {}) => writeFile(join(auto, 'inkstone-plugin.json'), JSON.stringify({ id: 'auto-up', version, process: 'plugin.mjs', startup: 'lazy', ...extra }))
    const body = (tag, setupFails = false) => writeFile(join(auto, 'plugin.mjs'), `
process.on('message', message => {
  if (message.type !== 'request') return
  const value = message.action === 'setup' ? ${setupFails ? "{ ok: false, error: 'setup broke' }" : '{ ok: true }'} : { tag: '${tag}' }
  process.send({ type: 'response', id: message.id, value })
})
process.on('disconnect', () => process.exit(0))
process.send({ type: 'ready' })
`)
    const installedTag = async () => /tag: '([^']+)'/.exec(await readFile(join(autoData, 'plugins', 'auto-up', 'plugin', 'plugin.mjs'), 'utf8'))?.[1]
    const boot = async () => {
      const host = new BundledPlugins({ sources: [autoSources], dataDir: autoData, runtime: process.execPath, complete: async () => '', showWindow: () => undefined, listProcesses: noScan })
      try { await host.startInstalled() } finally { await host.close() }
    }
    await manifest('1.0.0')
    await body('v100')
    const first = new BundledPlugins({ sources: [autoSources], dataDir: autoData, runtime: process.execPath, complete: async () => '', showWindow: () => undefined, listProcesses: noScan })
    ok((await first.action('auto-up', 'install')).ok, '旧版插件先装好')
    await first.close()

    await manifest('1.1.0')
    await body('v110')
    await boot()
    ok(await installedTag() === 'v110', '应用里的随包版本更新时，启动即自动升级已装副本')
    ok(JSON.parse(await readFile(join(autoData, 'plugins', 'auto-up', 'plugin', 'inkstone-plugin.json'), 'utf8')).version === '1.1.0', '已装副本的清单版本同步到新版')

    await manifest('1.0.5')
    await body('v105')
    await boot()
    ok(await installedTag() === 'v110', '随包版本更旧时不降级')

    await manifest('1.2.0', { setup: 'setup' })
    await body('v120', true)
    await boot()
    ok(await installedTag() === 'v110', '自动升级失败时回滚，保留旧版本')
    const leftovers = (await readdir(join(autoData, 'plugins', 'auto-up'))).filter((name) => /\.(new|old)$/.test(name))
    ok(leftovers.length === 0, '升级失败不留临时目录')

    await writeFile(join(autoData, 'plugins', 'auto-up', '.uninstalled'), '')
    await rm(join(autoData, 'plugins', 'auto-up', 'plugin'), { recursive: true, force: true })
    await manifest('1.3.0')
    await boot()
    ok(!existsSync(join(autoData, 'plugins', 'auto-up', 'plugin')), '用户卸载过的插件不会被自动装回')
  }
  await upgradeHost.close()
  console.log(`bundled-plugins: ${checks} checks passed (isolated subprocess, no network/model)`)
} finally {
  server?.stop()
  await upgradeHost?.close()
  await plugins?.close()
  for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name]
  Object.assign(process.env, env)
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
}
