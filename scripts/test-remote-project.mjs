import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { mkdir, writeFile, readFile, readdir, symlink } from 'node:fs/promises'
import { runSuite } from './lib/test-suite.mjs'
import { bundledPiRuntimeForTest } from './lib/pi-runtime-location.mjs'
import { remoteHostElectronStub } from './lib/electron-test-fixtures.mjs'

// Only replace the SSH process boundary. Run the production payloads under
// pwsh locally, or under Linux in WSL when explicitly requested on Windows.
const win = process.platform === 'win32'
const wsl = win && process.argv.includes('--wsl')
const windows = win && !wsl
const alias = windows ? 'inkstone-qa' : 'ssh:devbox'
const root = process.env.YAN_DATA_DIR
assert.match(root, /inkstone-test-/)
const local = join(root, 'local'), remote = join(root, '远端 项目')
const linuxPath = dir => wsl ? execFileSync('wsl.exe', ['--exec', 'wslpath', '-u', dir.replaceAll('\\', '/')], { encoding: 'utf8' }).trim() : dir
const project = linuxPath(remote)
const ext = name => resolve('resources/pi-extensions', name + '.js')
const sshFixture = {
  name: 'project-transport',
  setup(b) {
    b.onResolve({ filter: /^node:child_process$/ }, args => /(?:remote-project-ssh|linux-host)\.ts$/.test(args.importer) ? { path: 'ssh', namespace: 'fixture-ssh' } : undefined)
    b.onLoad({ filter: /.*/, namespace: 'fixture-ssh' }, () => ({ contents: 'export const spawn = (...args) => globalThis.simulateSSH(...args)' }))
  }
}

await runSuite(import.meta.url, async (ok, compile) => {
  for (const dir of [local, remote]) await mkdir(dir)
  const pi = process.env.YAN_PI_DIR
  Object.assign(process.env, { HOME: root, USERPROFILE: root, PI_OFFLINE: '1' })
  const S = await compile(null, {
    stdin: { resolveDir: process.cwd(), loader: 'ts', contents: `
      export { AgentController } from './src/main/agent'
      export { setRemoteController } from './src/main/remote-targets'
      export { setRemoteControlSshDir } from './src/main/remote-control-ssh-targets'
      export * from './src/main/remote-project'
    ` }, packages: 'external', plugins: [sshFixture, remoteHostElectronStub()]
  })
  const directive = `@${alias} 在 "${project}" 检查项目`
  const parsed = S.projectDirective(directive)
  assert.deepEqual(parsed, { alias, root: project })
  assert.deepEqual(S.projectDirective('@inkstone-pc D:\\工作区\\砚 修改'), { alias: 'inkstone-pc', root: 'D:\\工作区\\砚' })
  assert.deepEqual(S.projectDirective('@ssh:box /srv/app 检查'), { alias: 'ssh:box', root: '/srv/app' })
  assert.deepEqual(S.projectDirective('@ssh:box:/srv/app 检查'), { alias: 'ssh:box', root: '/srv/app' })
  assert.deepEqual(S.projectDirective('@ssh:box ~/app 检查'), { alias: 'ssh:box', root: '~/app' })
  assert.deepEqual(S.projectDirective('@ssh:box ~ 检查'), { alias: 'ssh:box', root: '~' })
  assert.deepEqual(S.projectDirective('@inkstone-pc ~/app 检查'), { alias: 'inkstone-pc', root: '' })
  for (const path of ['~/.ssh', '~/../other', '~/a/.env']) assert.throws(() => S.projectDirective(`@ssh:box ${path} 检查`))
  assert.equal(S.projectDirective('me@ssh:devbox is not a mention'), undefined)
  assert.throws(() => S.projectDirective('@ssh:box /srv/app @inkstone-pc D:/work'))
  for (const path of ['../other', '.ssh/config', 'auth.json', '.env', 'D:/elsewhere/a', '/etc/other', 'x\nfile']) assert.throws(() => S.projectFile(parsed, path))
  ok(S.projectFile(parsed, project + '/中文.txt') === '中文.txt', '识别远程根目录；拒绝越界、凭据路径和多目标歧义')
  const runtime = bundledPiRuntimeForTest('远程项目')
  if (!runtime) return
  let online = true, allowed = true, machine = 'qa-id', drop = false, duringApproval
  const approvals = [], attempts = []
  S.setRemoteControlSshDir(join(root, 'ssh'))
  S.setRemoteController({ list: async () => online ? [{ id: machine, state: 'online', computerName: 'QA', ...(windows ? { ssh: { alias } } : { linuxHost: 'devbox' }) }] : [] })
  globalThis.simulateSSH = (exe, args, options) => {
    assert.match(exe, /ssh(\.exe)?$/i)
    assert.equal(args.at(-2), windows ? alias : 'devbox')
    for (const flag of ['StrictHostKeyChecking=yes', 'ForwardAgent=no', 'BatchMode=yes']) assert.ok(args.includes(flag))
    assert.ok(!Object.keys(options.env).some(k => /^(YAN_|PI_)|TOKEN|API_KEY/i.test(k)))
    attempts.push(args.at(-2))
    if (drop) return spawn(process.execPath, ['-e', 'process.exit(255)'], options)
    if (windows) {
      assert.equal(args.at(-1), 'pwsh.exe -NoLogo -NoProfile -NonInteractive -Command -')
      return spawn('pwsh.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '-'], { ...options, env: { ...options.env, ProgramFiles: process.env.ProgramFiles, PATHEXT: process.env.PATHEXT, LOCALAPPDATA: process.env.LOCALAPPDATA } })
    }
    const cmd = ['/bin/sh', '-c', args.at(-1)]
    return wsl ? spawn('wsl.exe', ['--exec', ...cmd], options) : spawn(cmd[0], cmd.slice(1), options)
  }
  const requests = [], events = []
  let pending, agent, settled
  const provider = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    requests.push(JSON.parse(raw))
    const action = pending
    pending = undefined
    const id = requests.length
    const delta = action ? { tool_calls: [{ index: 0, id: `qa_${id}`, type: 'function', function: { name: action.name, arguments: JSON.stringify(action.input) } }] } : { content: 'Fixture done.' }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const chunk = (delta, finish_reason) => ({ id: `chatcmpl_${id}`, object: 'chat.completion.chunk', created: 1, model: 'one', choices: [{ index: 0, delta, finish_reason }] })
    for (const part of [chunk({ role: 'assistant', ...delta }, null), chunk({}, action ? 'tool_calls' : 'stop')]) res.write(`data: ${JSON.stringify(part)}\n\n`)
    res.end('data: [DONE]\n\n')
  })
  try {
    provider.listen(0, '127.0.0.1'); await once(provider, 'listening')
    await writeFile(join(pi, 'settings.json'), JSON.stringify({ packages: [], defaultProvider: 'fixture', defaultModel: 'one', compaction: { enabled: false } }))
    await writeFile(join(pi, 'models.json'), JSON.stringify({ providers: { fixture: { baseUrl: `http://127.0.0.1:${provider.address().port}/v1`, api: 'openai-completions', apiKey: 'test-only', models: [{ id: 'one', name: 'one', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32000, maxTokens: 2048 }] } } }))
    agent = new S.AgentController({
      cwd: local, piBin: join(runtime, 'dist/bundle/cli.js'),
      capability: { sessionId: 'runner-A', projectId: 'fixture', opsDir: join(root, 'ops'), binDir: join(root, 'bin'), artifactDir: join(root, 'artifacts'), devResourcesDir: resolve('resources') },
      shellFallbackExtension: ext('shell-fallback'), hostToolTokenExtension: ext('host-tool-token'), dangerGuardExtension: ext('danger-guard'), capabilityGuideExtension: ext('capability-guide'),
      confirmDanger: async req => {
        if (req.tool === 'remote.project') {
          assert.equal(req.sessionGrant, false)
          const detail = JSON.parse(req.detail)
          assert.equal(detail.target, alias); assert.equal(detail.root, project)
          approvals.push(detail.tool)
          await duringApproval?.(detail)
        }
        return { decision: allowed ? 'allow' : 'deny' }
      },
      push(m) {
        if (m.ch === 'turn-settled') settled?.(m.payload)
        if (m.ch === 'proc' || m.ch === 'notify') events.push(m.payload)
      }
    })
    agent.maybeGenerateTitle = async () => null
    const started = await agent.start()
    ok(started.ok && agent.remoteProjectReady(), '真实 pi 子进程加载路由并完成握手，仅连接回环模拟模型', started.error ?? JSON.stringify(events).slice(-900))
    const send = (text, fn = () => agent.send(text), queued = false) => S.sendProjectMessage(agent, text, fn, queued)
    const turn = async (text, name, input) => {
      pending = { name, input }
      let timer
      const done = new Promise((resolve, reject) => { settled = resolve; timer = setTimeout(() => reject(new Error(`Timeout ${JSON.stringify(events).slice(-400)}`)), 18000) })
      try {
        const sent = await send(text)
        assert.ok(sent.ok, sent.error)
        const result = await done
        assert.equal(result.outcome, 'completed', JSON.stringify(events).slice(-500))
        const reply = requests.at(-1).messages.at(-1)
        assert.equal(reply.role, 'tool', JSON.stringify(reply).slice(0, 220))
        return JSON.stringify(reply.content)
      } finally { clearTimeout(timer) }
    }
    const path = '位置.txt'
    await writeFile(join(local, path), 'LOCAL-ONLY')
    await writeFile(join(remote, path), 'REMOTE-ONLY\r\nsecond\r\n')
    const read = await turn(directive, 'read', { path, offset: 1, limit: 1 })
    ok(read.includes('REMOTE-ONLY') && !read.includes('second') && read.includes(`source=\\"ssh:${alias.replace('ssh:', '')}\\"`), '绑定后仅从目标读取指定行，结果标记为外部数据', read.slice(-500))
    ok(JSON.stringify(requests[0].messages).includes('Bound remote project'), '首轮模型已收到绑定提示')
    const sid = agent.getState().sessionId
    const sessionFile = agent.getState().sessionFile
    const revision = S.projectForSession(sid).revision
    assert.equal((await send('@本机', async () => ({ ok: false }))).ok, false)
    assert.equal((await send('@本机', async () => ({ ok: true }), true)).ok, false)
    ok(S.projectForSession(sid).revision === revision, '失败发送回滚，排队消息不能切换目标')
    const edit = await turn('修改第一行', 'edit', { path, edits: [{ oldText: 'REMOTE-ONLY', newText: '远程修改' }] })
    ok((await readFile(join(remote, path), 'utf8')) === '远程修改\r\nsecond\r\n', '下一轮原生 edit 仍在远端，保留 CRLF', edit.slice(-500))
    const write = await turn('新建文件', 'write', { path: '子目录/新建.txt', content: '只在远端' })
    ok((await readFile(join(remote, '子目录/新建.txt'), 'utf8').catch(() => '')) === '只在远端', '原生 write 在远端创建中文子目录与文件', write.slice(-500))
    const bash = await turn('查看项目', 'bash', { command: 'pwd; head -1 位置.txt' })
    ok(bash.includes('远程修改') && !bash.includes('LOCAL-ONLY'), 'bash 工作目录是远程项目', bash.slice(-500))
    const failed = await turn('检查失败状态', 'bash', { command: 'echo failed; exit 7' })
    ok(failed.includes('Exit code: 7') && failed.includes('failed'), '远程命令非零退出码与输出不丢失', failed.slice(-500))
    const rejected = await turn('检查越界', 'read', { path: '../outside.txt' })
    ok(/protected|outside/i.test(rejected), '项目外文件不会回退本地读取', rejected.slice(-300))
    await writeFile(join(remote, 'conflict.txt'), 'before')
    duringApproval = async detail => {
      if (detail.tool === 'edit') await writeFile(join(remote, 'conflict.txt'), 'concurrent')
    }
    const conflict = await turn('编辑冲突', 'edit', { path: 'conflict.txt', edits: [{ oldText: 'before', newText: 'after' }] })
    ok(/Remote file changed/i.test(conflict) && (await readFile(join(remote, 'conflict.txt'), 'utf8')) === 'concurrent', '审批期间文件被他人改写时停止编辑，不覆盖对方内容', conflict.slice(-480))
    const before = attempts.length
    duringApproval = () => { online = false }
    assert.match(await turn('审批期间撤销', 'write', { path, content: 'revoked' }), /changed/)
    duringApproval = undefined
    online = true
    allowed = false
    assert.match(await turn('拒绝写入', 'write', { path, content: 'denied' }), /denied|拒绝/)
    allowed = true
    machine = 'replacement'
    assert.match(await turn('旧别名不能换主机', 'read', { path }), /changed/)
    online = false
    assert.match(await turn('断开后写入', 'write', { path, content: 'offline' }), /offline/)
    machine = 'qa-id'; online = true
    ok(attempts.length === before, '审批拒绝、主机替换和离线未执行任何远端操作')
    drop = true
    assert.match(await turn('链接失败', 'write', { path, content: 'disconnect' }), windows ? /SSH failed/ : /连接 devbox 失败.*Check remote state/)
    drop = false
    ok(attempts.length === before + 1 && await readFile(join(local, path), 'utf8') === 'LOCAL-ONLY' && !(await readdir(local)).includes('子目录'), 'SSH 故障未重放，未改写本地同名文件')
    ok(approvals.includes('write') && approvals.includes('edit') && approvals.includes('read') && approvals.includes('bash'), '四类工具均走控制端单次审批')
    assert.match(await turn('@本机 回到本地', 'read', { path }), /LOCAL-ONLY/)
    ok(!S.projectForSession(sid), '用户显式解除后才恢复本地执行')
    const unbound = await turn('@' + alias + ' 检查项目', 'read', { path })
    ok(/absolute project directory/.test(unbound) && !unbound.includes('LOCAL-ONLY'), '仅指定电脑但未选目录时，不把相对路径解释为本机文件')
    assert.match(await turn(directive, 'read', { path }), /远程修改/)
    if (!win) {
      await symlink(remote, join(root, 'current'))
      const linked = await turn(`@${alias} ${root}/current 继续`, 'bash', { command: 'pwd; seq 1 20000' })
      ok(S.projectForSession(sid).root === project && /earlier bytes omitted/.test(linked) && linked.includes('20000'), '软链接目录绑定到真实路径；输出过长时保留结尾并说明', linked.slice(-300))
      const revision = S.projectForSession(sid).revision
      const count = attempts.length
      assert.ok((await send(`@${alias} ${root}/current 再看`, async () => ({ ok: true }))).ok)
      ok(S.projectForSession(sid).revision === revision && attempts.length === count, '重复写同一个软链接目录不重新绑定')
      const missing = await send(`@${alias} ${root}/不存在 检查`, async () => assert.fail('不应发送'))
      ok(!missing.ok && /没有这个目录/.test(missing.error) && S.projectForSession(sid).revision === revision, '目录不存在时不发送，保留原绑定', missing.error)
    }
    assert.ok((await agent.newSession()).ok)
    assert.match(await turn('新会话', 'read', { path }), /LOCAL-ONLY/)
    ok(S.projectForSession(sid)?.alias === alias && !S.projectForSession(agent.getState().sessionId), '新会话不继承原会话绑定')
    assert.ok(sessionFile && (await agent.switchSession(sessionFile)).ok)
    const resumed = await turn('继续', 'read', { path })
    ok(resumed.includes('远程修改') && !resumed.includes('LOCAL-ONLY'), '切回旧会话仍使用原绑定，未串用当前目录', resumed.slice(-300))
  } finally {
    await agent?.stop()
    provider.closeAllConnections(); provider.close()
    delete globalThis.simulateSSH
  }
})
