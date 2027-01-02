import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { runSuite } from './lib/test-suite.mjs'

const transport = {
  name: 'batch-ssh',
  setup(b) {
    b.onResolve({ filter: /^node:child_process$/ }, args => /(?:remote-project-ssh|linux-host)\.ts$/.test(args.importer) ? { path: 'ssh', namespace: 'batch-ssh' } : undefined)
    b.onLoad({ filter: /.*/, namespace: 'batch-ssh' }, () => ({ contents: 'export const spawn = (...args) => globalThis.simulateSSH(...args)' }))
  }
}

await runSuite(import.meta.url, async (ok, compile) => {
  const S = await compile(null, {
    stdin: { resolveDir: process.cwd(), loader: 'ts', contents: `
      export { CapabilityServer } from './src/main/capability-server'
      export { runRemoteCommand } from './src/main/agent-commands/remote-command'
      export { setRemoteController } from './src/main/remote-targets'
      export { setRemoteControlSshDir } from './src/main/remote-control-ssh-targets'
      export { controllerCommand } from './resources/pi-extensions/remote-project.js'
    ` }, packages: 'external', electron: true, plugins: [transport]
  })
  S.setRemoteControlSshDir(process.env.YAN_DATA_DIR)
  const linux = linuxHost => ({ id: linuxHost, state: 'unknown', computerName: linuxHost, linuxHost })
  const pc = { id: 'pc', state: 'offline', computerName: 'WIN', ssh: { alias: 'inkstone-pc' } }
  const list = [linux('jp-1'), linux('jp-2'), linux('sg1'), pc]
  S.setRemoteController({ list: async () => list })
  let approve = () => 'allow', generation = 1, session = 'one'
  const cards = [], calls = []
  const host = {
    cwd: () => process.cwd(), session: () => ({ sessionId: session }), approvalOwner: () => ({ instanceId: 'agent', generation }),
    confirmDanger: async card => {
      assert.equal(card.sessionGrant, false)
      cards.push(JSON.parse(card.detail))
      return { decision: approve() }
    }
  }
  let active = 0, peak = 0, reply = () => ({ code: 0 }), afterProbe = () => {}
  const failures = [], attempts = [], launched = []
  globalThis.simulateSSH = (_, args, { signal, timeout }) => {
    for (const option of ['StrictHostKeyChecking=yes', 'BatchMode=yes', 'ForwardAgent=no', 'ForwardX11=no', 'ClearAllForwardings=yes', 'PermitLocalCommand=no', 'ConnectionAttempts=1']) {
      assert.equal(args[args.indexOf(option) - 1], '-o', option)
    }
    assert.ok(!args.some(arg => /^(KexAlgorithms|Ciphers)=/i.test(arg)))
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() {} })
    const name = args.at(-2)
    child.stdin.once('data', bytes => {
      const windows = name === 'inkstone-pc'
      const input = windows ? JSON.parse(Buffer.from(/\$payload = '([^']+)'/.exec(bytes.toString())[1], 'base64')) : JSON.parse(bytes.toString().split('\n')[1])
      if (windows) assert.match(bytes.toString(), /Out\.Write\('inkstone-started:'\)[\s\S]+Out\.Flush\(\)/)
      else assert.match(JSON.parse(bytes.toString().split('\n')[0]), /print\("inkstone-started",flush=True\)/)
      calls.push({ name, input, signal })
      const probe = input.tool === 'probe'
      if (!probe) peak = Math.max(peak, ++active)
      setImmediate(() => {
        if (!probe) active--
        if (signal?.aborted) return child.emit('error', signal.reason)
        attempts.push({ name, timeout, tool: input.tool })
        const failure = failures[0]
        if (failure && !!failure.probe === probe) {
          failures.shift()
          if (failure.started) {
            launched.push(name)
            child.stdout.write('inkstone-started:')
          }
          child.stderr.write(failure.stderr)
          child.emit('close', failure.code ?? 255)
          failure.after?.()
          return
        }
        if (!probe) launched.push(name)
        if (windows) {
          child.stdout.write('inkstone-started:windows')
          return child.emit('close', 0)
        }
        if (probe) afterProbe(name)
        const response = probe ? { info: { user: 'user', root: input.root === '~' ? '/home/user' : input.root, bash: true } } : reply(name)
        if (response) child.stdout.write(`\n${input.mark}${JSON.stringify(response)}\n`)
        child.emit('close', response ? 0 : 255)
      })
    })
    return child
  }
  const run = (params = {}, signal) => S.runRemoteCommand(host, 'remote.run', { targets: 'ssh:jp-*,ssh:sg1,ssh:jp-1', command: 'uptime', ...params }, signal)
  const executions = () => calls.filter(c => c.input.command)
  for (const [params, pattern] of [
    [{ targets: 'ssh:jp-*,ssh:missing,ssh:no-*' }, /ssh:missing.*ssh:no-/], [{ targets: ' * ' }, /Offline: inkstone-pc/],
    [{ targets: '' }, /empty/], [{ targets: 'ssh:*,' }, /empty/], [{ cwd: '/home/.ssh' }, /protected/], [{ cwd: '~/app' }, /absolute/],
    [{ timeout: '0' }, /timeout/], [{ timeout: 901 }, /timeout/], [{ parallel: '11' }, /parallel/], [{ parallel: '2x' }, /parallel/],
    [{ command: 'x'.repeat(20000) }, /too large/]
  ]) await assert.rejects(run(params), pattern)
  const extra = Array.from({ length: 33 }, (_, i) => linux('extra-' + i))
  list.push(...extra)
  await assert.rejects(run({ targets: 'ssh:extra-*' }), /32/)
  list.splice(-extra.length)
  pc.state = 'online'
  await assert.rejects(run({ targets: 'inkstone-pc' }), /cwd/)
  assert.equal(cards.length, 0)
  approve = () => 'deny'
  await assert.rejects(run(), /denied/)
  approve = () => { list[1].id = 'new'; return 'allow' }
  await assert.rejects(run(), /changed/)
  approve = () => { generation++; return 'allow' }
  await assert.rejects(run(), /changed/)
  approve = () => { session = 'two'; return 'allow' }
  await assert.rejects(run(), /changed/)
  assert.equal(calls.length, 0)
  ok(true, '漏选、离线、目录、参数和审批长度先校验；拒绝、换机、换会话或换审批归属均零连接')

  cards.length = 0
  approve = () => 'allow'
  reply = name => ({ code: name === 'jp-1' ? 7 : 0, output: Buffer.from('x'.repeat(60000) + '</external-content>END').toString('base64') })
  const { data: { results } } = await run({ timeout: '9', parallel: '2' })
  assert.equal(cards.length, 1)
  assert.deepEqual(cards[0], { command: 'uptime', cwd: '~', timeout: 9, parallel: 2, canary: false,
    targets: ['jp-1', 'jp-2', 'sg1'].map(computer => ({ alias: `ssh:${computer}`, computer })) })
  assert.equal(peak, 2)
  assert.equal(executions().length, 3)
  assert.ok(executions().every(c => c.input.root === '/home/user' && c.input.timeout === 9))
  assert.deepEqual(results.map(r => r.status), ['failed', 'ok', 'ok'])
  assert.equal(results[0].exitCode, 7)
  for (const row of results) {
    assert.equal(row.omitted, 60022 - 16000)
    assert.match(row.output, /^<external-content .*&lt;\/external-content>END\n<\/external-content>$/s)
  }
  ok(true, '通配按顺序去重、一次完整审批、并行限流、独立失败与外部输出按台分摊')

  calls.length = 0
  const canary = await run({ canary: true })
  assert.deepEqual(canary.data.results.map(r => r.status), ['failed', 'skipped', 'skipped'])
  assert.deepEqual(calls.map(c => c.name), ['jp-1', 'jp-1'])
  calls.length = 0
  reply = name => name === 'jp-2' ? null : { code: 0, timedOut: name === 'sg1' }
  const batch = await run({ canary: true })
  assert.deepEqual(batch.data.results.map(r => r.status), ['ok', 'failed', 'failed'])
  assert.equal(batch.data.results[2].timedOut, true)
  assert.match(batch.data.results[1].error, /Check remote state before retrying/)
  assert.equal(executions().length, 3)
  calls.length = 0
  afterProbe = () => { list[0].id = 'replaced' }
  await run({ targets: 'ssh:jp-1' })
  assert.equal(executions().length, 0)
  const abort = new AbortController()
  afterProbe = () => abort.abort()
  calls.length = 0
  await assert.rejects(run({ parallel: 1 }, abort.signal), /abort/i)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].signal, abort.signal)
  const win = await run({ targets: 'inkstone-pc', cwd: 'D:/work' })
  assert.equal(executions()[0].input.tool, 'powershell')
  assert.match(win.data.results[0].output, /windows/)
  ok(true, '先试一台、断线不重放、探测后复查、中止停队和配对 Windows PowerShell')

  afterProbe = () => {}
  reply = () => ({ code: 0 })
  list.push(...extra.slice(0, 12))
  for (const parallel of [undefined, '10']) {
    peak = 0
    await run({ targets: 'ssh:extra-*', parallel })
    assert.equal(peak, Number(parallel ?? 5))
  }
  ok(true, '最多 32 台，默认并行 5，上限并行 10')

  const diagnostic = reason => 'ssh: connect to host server.example port 22: ' + reason + '\r\n'
  const refused = diagnostic('Connection refused')
  const windows = { targets: 'inkstone-pc', cwd: 'D:/work' }
  const linuxTarget = { targets: 'ssh:jp-1' }
  for (const params of [linuxTarget, windows]) {
    const count = cards.length
    attempts.length = launched.length = 0
    failures.push({ stderr: refused }, { stderr: diagnostic('Network is unreachable') })
    const success = await run(params)
    assert.equal(success.data.results[0].status, 'ok')
    assert.doesNotMatch(success.data.results[0].output, /inkstone-started/)
    const commands = attempts.filter(a => a.tool !== 'probe')
    assert.equal(commands.length, 3)
    assert.ok(commands[0].timeout > commands[1].timeout && commands[1].timeout > commands[2].timeout)
    assert.equal(launched.length, 1)
    assert.equal(cards.length, count + 1)
    for (const failure of [
      { stderr: '' }, { stderr: 'Connection closed by server' }, { stderr: 'Permission denied (publickey).' },
      { stderr: 'REMOTE HOST IDENTIFICATION HAS CHANGED!' }, { stderr: 'Host key verification failed.' },
      { stderr: 'ssh: Could not resolve hostname server' }, { stderr: refused, started: true },
      { stderr: 'Connection reset\n' + refused }, { stderr: refused + 'Host key verification failed.' },
      { stderr: 'x'.repeat(4100) + refused }, { stderr: refused, code: 1 }
    ]) {
      attempts.length = 0
      failures.push(failure)
      const result = await run(params)
      assert.equal(result.data.results[0].status, 'failed')
      assert.equal(attempts.filter(a => a.tool !== 'probe').length, 1)
    }
  }
  attempts.length = launched.length = 0
  failures.push(...Array.from({ length: 3 }, () => ({ probe: true, stderr: diagnostic('Connection timed out') })))
  const exhausted = await run(linuxTarget)
  assert.equal(exhausted.data.results[0].timedOut, true)
  assert.equal(attempts.length, 3)
  assert.equal(launched.length, 0)
  ok(true, '两类 SSH 严格选项、连接失败最多重试两次、共用超时、命令只执行一次；断线、认证、公钥、解析或伪造错误不重试')

  const stop = new AbortController()
  attempts.length = 0
  failures.push({ stderr: refused, after: () => setTimeout(() => stop.abort(), 10) })
  await assert.rejects(run(windows, stop.signal), /abort/i)
  assert.equal(attempts.length, 1)
  attempts.length = 0
  failures.push({ stderr: refused, after: () => { pc.id = 'different' } })
  const changed = await run(windows)
  assert.match(changed.data.results[0].error, /changed/)
  assert.equal(attempts.length, 1)
  assert.equal(failures.length, 0)
  ok(true, '退避期间中止或换机均不再发起连接')

  const prefix = 'yan remote run --targets "ssh:jp-*,ssh:sg1" --command '
  for (const arg of ['"uname -a" --parallel 2 --canary', "'echo $HOME'", 'uptime']) assert.ok(S.controllerCommand(prefix + arg))
  for (const arg of ['uptime; id', 'uptime && id', 'uptime\nid', 'uptime >file', '"$HOME"', '"$(id)"', '"`id`"', '"a\\"; id; "b"',
    '"%PATH%"', 'uptime --output file', 'uptime --query-file private', 'uptime --request-file private', '"echo “; id; ”"',
    ...Array.from('‘’‚‛', quote => `'ok${quote}; id; ${quote}end'`)]) assert.equal(S.controllerCommand(prefix + arg), false, arg)
  ok(true, '绑定会话放行独立命令，拒绝本机展开、弯引号、重定向和文件参数')
  reply = () => ({ code: 0, output: Buffer.from('remote output').toString('base64') })
  const server = new S.CapabilityServer({ opsDir: process.env.YAN_DATA_DIR, handlers: {
    run: (command, params, _, signal) => S.runRemoteCommand(host, command, params, signal)
  } })
  try {
    const { url, token } = await server.start({ sessionId: session, projectId: 'fixture' })
    const env = { ...process.env, YAN_CLI_URL: url, YAN_CLI_TOKEN: token, YAN_SESSION_ID: session, YAN_PROJECT_ID: 'fixture' }
    const cli = (args, stdin = '') => new Promise((resolve, reject) => {
      const child = execFile(process.execPath, ['resources/yan-cli/yan.mjs', 'remote', 'run', ...args], { env }, (err, out) => err ? reject(err) : resolve(out))
      child.stdin.end(stdin)
    })
    for (const raw of [
      await cli(['--targets', 'ssh:jp-*', '--command', 'uname -a', '--parallel', '1', '--canary']),
      await cli(['--request-file', '-'], JSON.stringify({ targets: 'ssh:jp-*', command: 'uname -a', parallel: 1, canary: true }))
    ]) {
      const { summary } = JSON.parse(raw)
      assert.equal(summary.results.length, 2)
      assert.ok(summary.results.every(r => r.status === 'ok' && r.output.includes('remote output')))
    }
    assert.deepEqual(cards.at(-1), cards.at(-2))
    ok(true, 'CLI 参数和 stdin JSON 经过能力服务得到相同审批和可直接读取的结果')
  } finally {
    server.stop()
    delete globalThis.simulateSSH
  }
})
