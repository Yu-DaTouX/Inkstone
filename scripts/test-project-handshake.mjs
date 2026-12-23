import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { runSuite } from './lib/test-suite.mjs'
import { bundledPiRuntimeForTest } from './lib/pi-runtime-location.mjs'
import { remoteHostElectronStub } from './lib/electron-test-fixtures.mjs'
import { callHostTool } from '../resources/pi-extensions/host-tool-call.js'
import { announceReady } from '../resources/pi-extensions/remote-project.js'

const root = process.env.YAN_DATA_DIR
assert.match(root, /inkstone-test-/)
const ext = (name) => resolve('resources/pi-extensions', `${name}.js`)

await runSuite(import.meta.url, async (ok, compile) => {
  const delays = []
  const received = []
  const host = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    received.push(JSON.parse(raw).params)
    await sleep(delays.shift() ?? 0)
    res.end(JSON.stringify({ ok: true, summary: { ready: true } }))
  })
  host.listen(0, '127.0.0.1')
  await once(host, 'listening')
  const env = { YAN_RUNNER_ID: 'r', YAN_CLI_URL: `http://127.0.0.1:${host.address().port}/rpc`, YAN_CLI_TOKEN: 't', YAN_SESSION_ID: 's', YAN_PROJECT_ID: 'p' }
  const call = (input) => callHostTool({ ...input, env })
  const quick = { timeoutMs: 150, retryTimeoutMs: 150, retryDelayMs: 20 }
  try {
    delays.push(600)
    const late = await call({ command: 'x', params: {}, toolCallId: 'a', signal: AbortSignal.timeout(100) })
    ok(late.timedOut === true && late.cancelled === false && /did not respond in time/.test(late.error), '超时写明主进程未及时响应，不再报成 cancelled')
    const stop = new AbortController()
    delays.push(600)
    setTimeout(() => stop.abort(), 50)
    const stopped = await call({ command: 'x', params: {}, toolCallId: 'b', signal: stop.signal })
    ok(stopped.cancelled === true && !stopped.timedOut, '用户取消仍是取消')

    received.length = 0
    const direct = await announceReady(call, 'i1', quick)
    ok(direct.ready && received.length === 1 && received[0].instance === 'i1' && received[0].timing.attempt === 1, '主进程及时响应时一次握手完成')

    received.length = 0
    delays.push(600, 600)
    const slow = await announceReady(call, 'i2', quick)
    ok(!slow.ready, '超时不抛错，扩展继续加载')
    ok(await slow.settled === true && received.length === 3 && received.at(-1).timing.attempt === 3 && received.at(-1).timing.startedAt === received[0].timing.startedAt, '后台重试到主进程响应为止，并带上累计等待的起点')

    await assert.rejects(announceReady(async () => ({ ok: false, error: 'Remote project runner changed' }), 'i3', quick), /runner changed/)
    let calls = 0
    const gone = await announceReady(async () => (++calls === 1 ? { ok: false, timedOut: true } : { ok: false, error: 'ECONNREFUSED' }), 'i4', quick)
    ok(await gone.settled === false && calls === 2, '主进程明确拒绝或已退出时停止重试')
  } finally {
    host.closeAllConnections()
    host.close()
  }

  const { ProjectHandshakeTiming } = await compile('src/main/project-handshake-timing.ts')
  const fast = new ProjectHandshakeTiming(1000).received({ attempt: 1, startedAt: 1200, sentAt: 1200, piLagMs: 7 }, 1210)
  ok(!fast.slow && /attempt=1 waitedMs=10 transitMs=10 sinceSpawnMs=210 mainLagMs=\d+ piLagMs=7/.test(fast.text), '正常握手记录耗时')
  const blocked = new ProjectHandshakeTiming()
  await sleep(60)
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300)
  await sleep(60)
  const stall = blocked.received({ attempt: 2, startedAt: Date.now() - 6000, sentAt: Date.now() })
  ok(stall.slow && Number(/mainLagMs=(\d+)/.exec(stall.text)[1]) >= 250, '主进程被占住时能记下最长停顿', stall.text)
  ok(blocked.received({}) === null && blocked.pending() === null, '收到后停止计时，重复的 ready 不再记录')
  const hostile = new ProjectHandshakeTiming().received({ attempt: 'x\ny', sentAt: 'bad' })
  ok(!/[\n]|bad/.test(hostile.text), '非数字字段不进日志')

  const runtime = bundledPiRuntimeForTest('握手超时')
  if (!runtime) return
  const local = join(root, 'local')
  await mkdir(local)
  Object.assign(process.env, { HOME: root, USERPROFILE: root, PI_OFFLINE: '1' })
  const pi = process.env.YAN_PI_DIR
  const settings = (extra = {}) => writeFile(join(pi, 'settings.json'), JSON.stringify({ packages: [], defaultProvider: 'fixture', defaultModel: 'one', ...extra }))
  await settings()
  await writeFile(join(pi, 'models.json'), JSON.stringify({ providers: { fixture: { baseUrl: 'http://127.0.0.1:9/v1', api: 'openai-completions', apiKey: 'test-only', models: [{ id: 'one', name: 'one', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32000, maxTokens: 2048 }] } } }))
  const S = await compile(null, {
    stdin: { resolveDir: process.cwd(), loader: 'ts', contents: `
      export { AgentController } from './src/main/agent'
      export * from './src/main/remote-project'
    ` }, packages: 'external', plugins: [remoteHostElectronStub()]
  })
  const createAgent = () => new S.AgentController({
    cwd: local, piBin: join(runtime, 'dist/bundle/cli.js'),
    capability: { sessionId: 'runner-H', projectId: 'fixture', opsDir: join(root, 'ops'), binDir: join(root, 'bin'), artifactDir: join(root, 'artifacts'), devResourcesDir: resolve('resources') },
    shellFallbackExtension: ext('shell-fallback'), hostToolTokenExtension: ext('host-tool-token'), dangerGuardExtension: ext('danger-guard'),
    push() {}
  })
  const agent = createAgent()
  const run = agent.runCapabilityCommand.bind(agent)
  let release
  const busy = new Promise((done) => { release = done })
  agent.runCapabilityCommand = async (command, params, signal) => {
    if (command === 'remote.project' && params.action === 'ready') await busy
    return run(command, params, signal)
  }
  try {
    const began = Date.now()
    const started = await agent.start()
    ok(started.ok && Date.now() - began >= 5000, '真实 pi：主进程超过 5 秒不响应握手，仍能启动', started.error)
    ok(!agent.remoteProjectReady(), '握手完成前远程项目保持未就绪')
    const sid = agent.getState().sessionId
    const directive = await S.sendProjectMessage(agent, '@ssh:box /srv/app 检查', async () => assert.fail('不应发送'))
    ok(!directive.ok && !S.projectForSession(sid), '未就绪时不能绑定远程项目，也不会在本机执行', directive.error)
    release()
    for (let i = 0; i < 150 && !agent.remoteProjectReady(); i++) await sleep(100)
    ok(agent.remoteProjectReady(), '主进程恢复后，后台重试完成握手')
  } finally {
    release()
    await agent.stop()
  }

  const proxied = []
  const proxy = createServer((req, res) => { proxied.push(req.url); res.statusCode = 403; res.end() })
  proxy.on('connect', (req, socket) => { proxied.push(req.url); socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n') })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  const url = `http://127.0.0.1:${proxy.address().port}`
  const clearProxyEnv = () => { for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy']) delete process.env[key] }
  try {
    for (const [label, env, extra] of [
      ['HTTP_PROXY 环境变量', { HTTP_PROXY: url, HTTPS_PROXY: url }],
      ['已有不含本机的 no_proxy', { HTTP_PROXY: url, no_proxy: 'corp.invalid' }],
      ['pi 的 httpProxy 设置', {}, { httpProxy: url }]
    ]) {
      clearProxyEnv()
      Object.assign(process.env, env)
      await settings(extra)
      const viaProxy = createAgent()
      try {
        const started = await viaProxy.start()
        ok(started.ok && viaProxy.remoteProjectReady(), `真实 pi：${label}指向拒绝本机地址的代理，仍能启动并握手`, started.error)
        assert.deepEqual(proxied.splice(0), [], '连回砚的请求不经过代理')
      } finally {
        await viaProxy.stop()
      }
    }
  } finally {
    clearProxyEnv()
    proxy.closeAllConnections()
    proxy.close()
  }
})
