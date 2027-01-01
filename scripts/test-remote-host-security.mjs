import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { makeRunnerAgent } from './lib/runner-test-fixture.mjs'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const scratch = await mkdtemp(join(tmpdir(), 'inkstone-remote-host-sec-'))
const repo = join(scratch, 'repo')
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

const stubModules = {
  electron: 'export const nativeImage = { createFromBuffer: () => ({ isEmpty: () => false }) }',
  './remote-approval': 'export const approvalDigest = () => "d"; export const applyHumanApproval = async () => ({ ok: false }); export const remoteApprovalQuestion = (request) => request',
  './image-store': 'export const localizeImage = () => ""',
  './title': 'export const setManualTitle = async () => ({ ok: true }); export const manualTitles = async () => ({}); export const cachedTitles = async () => ({})',
  './settings': 'export const getSettings = (...args) => globalThis.__rh.getSettings(...args); export const updateSettings = async () => { throw new Error("unexpected settings write") }',
  './sessions': 'export const listSessions = (...args) => globalThis.__rh.listSessions(...args); export const deleteSession = async (file) => { globalThis.__rh.deleted.push(file); return "tok" }; export const restoreSession = async () => undefined; export const sessionsToDelete = async () => []; export const SESSIONS_DIR = ""',
  './session-search': 'export const searchSessionText = (...args) => globalThis.__rh.search(...args)',
  './codex-accounts': 'export const codexInstances = async () => new Map(); export const listCodexAccounts = async () => []',
  './paths': `export const YAN_DIR = ${JSON.stringify(join(scratch, 'yan'))}; export const PI_AGENT_DIR = ${JSON.stringify(join(scratch, 'pi'))}`
}
const stubPlugin = {
  name: 'stubs',
  setup(api) {
    api.onResolve({ filter: /.*/ }, (args) => (Object.prototype.hasOwnProperty.call(stubModules, args.path) ? { path: args.path, namespace: 'stub' } : undefined))
    api.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({ contents: stubModules[args.path], loader: 'js' }))
  }
}

try {
  await mkdir(repo, { recursive: true })
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 't@example.com')
  git('config', 'user.name', 't')
  git('config', 'core.autocrlf', 'false')
  await writeFile(join(repo, 'a.txt'), 'main\n')
  await writeFile(join(repo, 'b.txt'), 'b\n')
  git('add', '.')
  git('commit', '-q', '-m', 'init')
  git('switch', '-q', '-c', 'feature/x')
  await writeFile(join(repo, 'a.txt'), 'feature\n')
  await writeFile(join(repo, 'only-feature.txt'), 'f\n')
  git('add', '.')
  git('commit', '-q', '-m', 'feature')
  git('switch', '-q', 'main')

  const now = Date.now()
  const mk = (id, extra = {}) => ({ id, path: join(scratch, `${id}.jsonl`), cwd: repo, projectId: 'p', scope: 'project', title: id, named: true, createdAt: now, updatedAt: now, messageCount: 1, ...extra })
  const sessions = [mk('s-idle'), mk('s-running'), mk('s-other', { cwd: join(scratch, 'elsewhere') }), mk('s-sub', { cwd: join(repo, 'pkg') })]
  const state = { running: new Set(['s-running']), hits: [] }
  globalThis.__rh = {
    deleted: [],
    getSettings: async () => ({ projects: [{ id: 'p', cwd: repo, name: 'p' }], cwd: repo, piBin: 'pi' }),
    listSessions: async () => sessions,
    search: async () => ({ hits: state.hits })
  }
  const chainStore = { load: async () => {}, chains: () => [], chainOf: () => null, isRepresentative: () => true, representativeOf: (file) => file, forget: async () => true }
  const runners = {
    statuses: () => sessions.map((s) => ({ id: s.id, runId: `r-${s.id}`, sessionId: s.id, sessionFile: s.path, running: state.running.has(s.id), waiting: false, generation: 1, cwd: s.cwd })),
    agentOf: () => null,
    stopBySessionFile: async () => true
  }
  const fakeHost = {
    runners: () => runners, ac: () => null, sessionChains: chainStore, push: () => {}, pushRunners: () => {},
    validateCwd: async (cwd) => ({ ok: true, cwd }), win: () => null, remoteAccess: () => null, projectIdForCwd: () => 'p',
    authorizeReadCwd: async (cwd) => state.authorized?.(cwd) === false ? { ok: false, error: 'denied' } : { ok: true, cwd }
  }

  const built = await build({ entryPoints: [join(ROOT, 'src/main/remote-host.ts')], bundle: true, write: false, platform: 'node', format: 'esm', target: 'node20', logLevel: 'silent', plugins: [stubPlugin], external: ['electron'] })
  const bundlePath = join(scratch, 'remote-host.bundle.mjs')
  await writeFile(bundlePath, built.outputFiles[0].text, 'utf8')
  const mod = await import(pathToFileURL(bundlePath).href)
  mod.configureRemoteHost(fakeHost)

  {
    const opened = []
    const remembered = []
    const limit = 2
    let used = 0
    const registry = {
      limit,
      async select({ preview, cwd }) {
        if (preview) return { ok: true, deferred: true, deferredReason: used >= limit ? 'limit' : 'preview' }
        if (used >= limit) return { ok: false, error: 'Concurrent session limit reached (2)' }
        used++
        return { ok: true, id: cwd, sessionId: 'session-' + used }
      }
    }
    mod.configureRemoteHost({
      ...fakeHost, runners: () => registry, pushRunnerSnapshot: async () => {},
      openSessionWorktree: async () => {
        const cwd = join(scratch, 'tree-' + opened.length)
        opened.push(cwd)
        await Promise.resolve()
        return { ok: true, cwd }
      },
      rememberRunnerSession: async (result) => remembered.push(result.id)
    })
    const results = await Promise.all(Array.from({ length: 4 }, () => mod.remoteNewSession('p', true)))
    assert.equal(new Set(results.filter(r => r.ok).map(r => r.data.sessionId)).size, 2)
    assert.equal(results.filter(r => r.status === 409 && /上限|limit/i.test(r.error) && r.error.includes('2')).length, 2)
    assert.equal(opened.length, 2, '并发超限不能留下无人使用的工作树')
    assert.deepEqual(remembered, opened)
    mod.configureRemoteHost(fakeHost)
  }

  {
    const fixture = await build({
      stdin: { contents: `
        export { RunnerRegistry } from './src/main/runners'
        export { createTools } from './src/main/inkstone-mcp/tools'
        export { InkstoneError } from './src/main/inkstone-mcp/connection'
      `, resolveDir: ROOT, loader: 'ts' },
      bundle: true, write: false, platform: 'node', format: 'esm', target: 'node20', logLevel: 'silent', plugins: [stubPlugin]
    })
    const file = join(scratch, 'full-registry.mjs')
    await writeFile(file, fixture.outputFiles[0].text)
    const { RunnerRegistry, createTools, InkstoneError } = await import(pathToFileURL(file).href)
    const registry = new RunnerRegistry({
      limit: 5,
      createAgent: (id, cwd) => makeRunnerAgent({ state: { sessionId: 'session-' + id, cwd, isAgentRunning: true } })
    })
    for (let i = 0; i < 5; i++) assert.ok((await registry.select({ cwd: repo })).ok)
    const before = registry.statuses().map(r => r.sessionId)
    assert.equal(before.length, 5)
    let opened = 0
    mod.configureRemoteHost({
      ...fakeHost, runners: () => registry, rememberRunnerSession: async () => {},
      openSessionWorktree: async () => { opened++; return { ok: true, cwd: join(scratch, 'unused') } }
    })
    const tools = createTools({ call: async (action, args) => {
      if (action === 'info') return {}
      assert.equal(action, 'session.new')
      const result = await mod.executeRemoteCommand({ action: 'new', ...args })
      if (!result.ok) throw new InkstoneError(result.error, result.code, result.status)
      return result.data
    } })
    const response = await tools('inkstone_send', { text: '任务', project_id: 'p', worktree: true }, { agent: 'fixture' })
    const denied = JSON.parse(response.content[0].text)
    assert.equal(denied.code, 'session_limit')
    assert.match(denied.error, /5/)
    assert.equal(opened, 0, '五个会话全忙时不能先创建工作树')
    assert.deepEqual(registry.statuses().map(r => r.sessionId), before)
    mod.configureRemoteHost(fakeHost)
  }

  for (const stalled of ['preview', 'worktree', 'select']) {
    const gate = Promise.withResolvers()
    const performed = []
    let blocked = true
    const step = (name, result) => {
      performed.push(name)
      if (blocked && name === stalled) {
        blocked = false
        return gate.promise.then(() => result)
      }
      return result
    }
    const registry = {
      select: async ({ preview }) => preview ? step('preview', { ok: true, deferredReason: 'preview' }) : step('select', { ok: true, id: 'r' })
    }
    mod.configureRemoteHost({
      ...fakeHost, runners: () => registry, pushRunnerSnapshot: async () => {},
      openSessionWorktree: async () => step('worktree', { ok: true, cwd: repo }),
      rememberRunnerSession: async () => { performed.push('remember') }
    })
    const flush = () => new Promise(resolve => setImmediate(resolve))
    mock.timers.enable({ apis: ['setTimeout'] })
    try {
      let expired
      const first = mod.remoteNewSession('p', true).then(r => { expired = r })
      await flush()
      assert.equal(performed.at(-1), stalled)
      mock.timers.tick(30_000)
      let later
      const second = mod.remoteNewSession('p').then(r => { later = r })
      await flush()
      assert.equal(later, undefined)
      mock.timers.tick(59_000)
      await flush()
      assert.equal(expired?.status, 504, stalled + ' 挂起时须在 MCP 的 90 秒之前返回')
      assert.equal(later?.ok, true, '下一个请求不能被永久阻塞')
      const done = performed.slice()
      gate.resolve()
      await Promise.all([first, second])
      await flush()
      assert.deepEqual(performed, done, '超时的旧请求迟到后不能继续建树、选实例或登记')
    } finally {
      mock.timers.reset()
      gate.resolve()
      await flush()
      mod.configureRemoteHost(fakeHost)
    }
  }

  const running = await mod.remoteDeleteSession('s-running')
  assert.equal(running.ok, false)
  assert.equal(running.status, 409, '运行中的会话不能被手机删除')
  assert.equal(globalThis.__rh.deleted.length, 0, '运行中的会话没有被动过')
  const idle = await mod.remoteDeleteSession('s-idle')
  assert.equal(idle.ok, true)
  assert.equal(globalThis.__rh.deleted.length, 1)
  assert.equal((await mod.remoteDeleteSession('missing-id')).status, 404)

  const listing = await mod.remoteBranches('s-running')
  assert.equal(listing.ok, true)
  assert.deepEqual(listing.data.branches.map((b) => b.name).sort(), ['feature/x', 'main'])
  assert.ok(!JSON.stringify(listing).includes(scratch.replace(/\\/g, '\\\\')) && !JSON.stringify(listing).includes(repo), '分支列表不含本机路径')

  state.running.clear()
  const attacks = ['-fv', '--detach', '--orphan=evil', '-c', '--force', 'main; touch pwned', 'main && echo x', '$(touch pwned)', 'HEAD', '@', 'refs/heads/main', 'origin/main', 'nope', '../main', 'feature/x ', 'MAIN', '-']
  for (const branch of attacks) {
    const result = await mod.remoteSwitchBranch('s-idle2' in {} ? 's-idle2' : 's-running', branch)
    assert.equal(result.ok, false, `分支名 ${JSON.stringify(branch)} 被拒绝`)
  }
  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'main', '攻击后仍在 main')
  assert.ok(!existsSync(join(repo, 'pwned')) && !existsSync(join(repo, 'evil')), '没有命令被执行')
  assert.equal(git('status', '--porcelain'), '', '攻击没有留下任何改动')

  await writeFile(join(repo, 'a.txt'), 'local edit worth keeping\n')
  const dirty = await mod.remoteSwitchBranch('s-running', 'feature/x')
  assert.equal(dirty.ok, false, '会被覆盖的未提交改动阻止切换')
  assert.equal(await readFile(join(repo, 'a.txt'), 'utf8'), 'local edit worth keeping\n', '未提交改动完整保留')
  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'main')
  git('checkout', '--', 'a.txt')

  await writeFile(join(repo, 'only-feature.txt'), 'untracked precious\n')
  const collide = await mod.remoteSwitchBranch('s-running', 'feature/x')
  assert.equal(collide.ok, false, '会覆盖未跟踪文件的切换被拒绝')
  assert.equal(await readFile(join(repo, 'only-feature.txt'), 'utf8'), 'untracked precious\n', '未跟踪文件完整保留')
  await rm(join(repo, 'only-feature.txt'))

  state.running.add('s-running')
  const busy = await mod.remoteSwitchBranch('s-running', 'feature/x')
  assert.equal(busy.status, 409, '会话运行中不能切换分支')
  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'main')
  state.running.clear()

  const switched = await mod.remoteSwitchBranch('s-running', 'feature/x')
  assert.equal(switched.ok, true, JSON.stringify(switched))
  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'feature/x')
  git('switch', '-q', 'main')

  state.hits = [
    { path: sessions[0].path, snippet: 'x'.repeat(500), matches: 2 },
    { path: join(scratch, 'ghost.jsonl'), snippet: '不在手机可见列表里', matches: 1 }
  ]
  const found = await mod.remoteSearch('x')
  assert.equal(found.data.hits.length, 1, '搜索只返回手机可见会话的命中')
  assert.ok(found.data.hits[0].snippet.length <= 201)
  assert.deepEqual(Object.keys(found.data.hits[0]).sort(), ['matches', 'sessionId', 'snippet'], '搜索命中不带路径')
  assert.deepEqual(await mod.remoteSearch('   '), { ok: true, data: { hits: [] } })

  await writeFile(join(repo, 'a.txt'), 'changed\n')
  const insight = await mod.remoteInsight('s-running')
  assert.equal(insight.ok, true)
  const serialized = JSON.stringify(insight.data)
  assert.ok(!serialized.includes(repo.replace(/\\/g, '\\\\')) && !serialized.includes(scratch.replace(/\\/g, '\\\\')), 'insight 不含本机绝对路径')
  assert.equal(insight.data.changes?.files[0]?.path, 'a.txt', '改动文件使用仓库相对路径')

  await writeFile(join(repo, 'new.txt'), 'token=ghp_abcdefghijklmnopqrstuvwxyz0123456789\nhello\n')
  await writeFile(join(repo, 'huge.txt'), 'x'.repeat(100).concat('\n').repeat(3000))
  assert.deepEqual((await mod.remoteSessionList(100, new Set(['other']))).data.sessions, [])
  assert.ok((await mod.remoteSessionList(100, new Set(['p']))).data.sessions.some(s => s.id === 's-running'))
  {
    const previous = chainStore.chains
    const hidden = mk('secret-part', { projectId: 'another' })
    sessions.push(hidden)
    chainStore.chains = () => [{ segments: [{ sessionFile: hidden.path }, { sessionFile: mk('s-running').path }] }]
    const webList = await mod.remoteSessionList(100, new Set(['p']))
    assert.ok(!webList.data.sessions.some(s => s.id === 's-running'), '网页不能经代表段读取跨项目历史')
    chainStore.chains = previous
    sessions.pop()
  }
  const diff = await mod.remoteSessionDiff('s-running')
  assert.equal(diff.ok, true, JSON.stringify(diff))
  const byPath = Object.fromEntries(diff.data.files.map((file) => [file.path, file]))
  assert.match(byPath['a.txt'].patch, /^\+changed$/m, '已跟踪文件带补丁正文')
  assert.match(byPath['new.txt'].patch, /^\+hello$/m, '未跟踪文件也带补丁正文')
  assert.ok(!byPath['new.txt'].patch.includes('ghp_abcdefghijklmnopqrstuvwxyz0123456789'), '补丁里的密钥已遮住')
  assert.deepEqual([byPath['huge.txt'].omitted, byPath['huge.txt'].patch], ['large', undefined], '太大的文件只给行数')
  const sent = JSON.stringify(diff.data)
  assert.ok(![scratch, scratch.replace(/\\/g, '\\\\'), scratch.replace(/\\/g, '/')].some((form) => sent.includes(form)), 'diff 不含本机绝对路径')
  assert.equal((await mod.remoteSessionDiff('no-such-session')).ok, false, '不存在的会话读不到改动')
  await rm(join(repo, 'new.txt'))

  await mkdir(join(repo, 'pkg'))
  await writeFile(join(repo, 'pkg', 'own.txt'), 'own\n')
  for (const name of ['.env', 'server.pem', 'auth.json.bak']) await writeFile(join(repo, name), 'plain-looking-value\n')
  await mkdir(join(repo, '.inkstone-mcp'))
  await writeFile(join(repo, '.inkstone-mcp', 'fixture.json'), 'fixture-private')
  await writeFile(join(repo, '.env.example'), 'PORT=3000\n')
  await writeFile(join(repo, 'blob.bin'), Buffer.from([0, 1, 2, 3, 0]))
  await writeFile(join(repo, 'hex.txt'), 'ab'.repeat(50_000) + '\ntail\n')
  const began = performance.now()
  const more = await mod.remoteSessionDiff('s-running')
  const spent = performance.now() - began
  const kinds = Object.fromEntries(more.data.files.map((file) => [file.path, file]))
  for (const name of ['.env', 'server.pem', 'auth.json.bak']) assert.deepEqual([kinds[name].omitted, kinds[name].patch], ['sensitive', undefined], `${name} 整份不给手机`)
  assert.equal(kinds['.inkstone-mcp/fixture.json'].omitted, 'sensitive', '配对目录不可经会话改动转发')
  assert.match(kinds['.env.example'].patch, /^\+PORT=3000$/m, '示例配置照常能看')
  assert.equal(kinds['blob.bin'].omitted, 'binary')
  assert.match(kinds['hex.txt'].patch, /^\+tail$/m, '超长的一行只给字数，同文件其他行照常')
  assert.ok(!kinds['hex.txt'].patch.includes('abababab') && spent < 5_000, `十万字符的单行不会卡住（${Math.round(spent)}ms）`)

  // 会话开在仓库的子目录：仓库根没授权时只看得到自己这一块
  state.authorized = (cwd) => cwd.replace(/\\/g, '/').endsWith('/pkg')
  const scoped = await mod.remoteSessionDiff('s-sub')
  assert.deepEqual(scoped.data.files.map((file) => file.path), ['own.txt'], '看不到同仓库别处的改动')
  assert.deepEqual((await mod.remoteInsight('s-sub')).data.changes.files.map((file) => file.path), ['own.txt'], '概览里也只有自己这一块')
  state.authorized = undefined
  assert.ok((await mod.remoteSessionDiff('s-sub')).data.files.some((file) => file.path === '.env'), '仓库根已授权时看整个仓库')
  assert.deepEqual((await mod.remoteSessionDiff('s-sub', 'p')).data.files.map(file => file.path), ['own.txt'], '网页设备不继承桌面扩大到仓库根的授权')
  assert.equal((await mod.remoteSessionDiff('s-sub', 'another')).status, 404, '网页设备读取前再次核实项目')
  for (const name of ['pkg', '.env', 'server.pem', 'auth.json.bak', '.env.example', 'blob.bin', 'hex.txt', 'huge.txt']) await rm(join(repo, name), { recursive: true })

  fakeHost.validateCwd = async () => ({ ok: false, error: 'gone' })
  assert.equal((await mod.remoteSessionDiff('s-running')).status, 409, '目录已经不在时报错，不说成没有改动')
  fakeHost.validateCwd = async (cwd) => ({ ok: true, cwd })

  const run = (sessionId, startedAt, phase, extra = {}) => ({ runId: `${sessionId}-${startedAt}`, sessionId, kind: 'session', startedAt, phase, ...extra })
  assert.deepEqual(mod.remoteUnreadSessions([
    run('fresh', 1, { kind: 'done', at: 1, seen: false }),
    run('failed', 1, { kind: 'failed', at: 1, seen: false }),
    run('read', 1, { kind: 'done', at: 1, seen: true }),
    run('stopped', 2, { kind: 'stopped', at: 2, by: 'user' }), run('stopped', 1, { kind: 'done', at: 1, seen: false }),
    run('subagent:x', 1, { kind: 'done', at: 1, seen: false }, { kind: 'subagent' })
  ]).sort(), ['failed', 'fresh'], '未读只看每个会话最近一次运行，子代理不算')

  const subs = [{ id: 'sub-one', parentSessionId: 's-running', status: 'running' }, { id: 'sub-two', parentSessionId: 'other', status: 'running' }, { id: 'sub-three', parentSessionId: 's-running', status: 'done' }]
  const stopped = []
  const stop = async (id) => { stopped.push(id); return { ok: true } }
  assert.equal((await mod.remoteStopSubagent('s-running', 'sub-two', subs, stop)).status, 404, '不能越过会话去停别的会话的子代理')
  assert.equal((await mod.remoteStopSubagent('s-running', 'sub-three', subs, stop)).status, 409)
  assert.equal((await mod.remoteStopSubagent('s-running', 'sub-one', subs, stop)).ok, true)
  assert.deepEqual(stopped, ['sub-one'])

  {
    const artifact = { id: 'test', filename: '报告 #1.txt', mediaType: 'text/plain', path: join(scratch, 'empty.txt') }
    fakeHost.readHistoryWithArtifacts = async () => ({ messages: [{ artifacts: [artifact] }] })
    const fetchArtifact = (program = true) => mod.remoteArtifact('s-running', artifact.id, program)
    await writeFile(artifact.path, '')
    assert.equal((await fetchArtifact()).bytes, 0)
    await writeFile(artifact.path, Buffer.alloc(10 * 1024 * 1024 + 1))
    assert.equal((await fetchArtifact()).status, 413)
    artifact.filename = '.env'
    assert.equal((await fetchArtifact()).status, 403, '凭据成果不能下载，不能用大小错误探测')
    artifact.filename = '普通.txt'
    artifact.path = join(scratch, '.env')
    await writeFile(artifact.path, 'fixture')
    assert.equal((await fetchArtifact()).status, 403, '显示名普通，实际路径是凭据')
    assert.equal((await fetchArtifact(false)).path, artifact.path, '用户本人可以通过手机下载自己的成果')
    assert.equal((await mod.remoteArtifact('s-running', artifact.id)).path, artifact.path, '网页默认调用与原行为一致')
    const alias = join(scratch, 'alias.txt')
    if (await symlink(artifact.path, alias).then(() => true, () => false)) {
      artifact.path = alias
      assert.equal((await fetchArtifact()).status, 403)
    }
  }

  const attachmentBuilt = await build({ entryPoints: [join(ROOT, 'src/main/attachment-file.ts')], bundle: true, write: false, platform: 'node', format: 'esm', target: 'node20', logLevel: 'silent', plugins: [stubPlugin] })
  const attachmentPath = join(scratch, 'attachment-file.bundle.mjs')
  await writeFile(attachmentPath, attachmentBuilt.outputFiles[0].text, 'utf8')
  const { managedAttachment } = await import(pathToFileURL(attachmentPath).href)
  const store = join(scratch, 'store')
  await mkdir(store, { recursive: true })
  const good = 'a'.repeat(40) + '.png'
  await writeFile(join(store, good), 'png')
  await writeFile(join(scratch, 'secret.txt'), 'secret')
  assert.equal((await managedAttachment(pathToFileURL(join(store, good)).href, store))?.mimeType, 'image/png')
  assert.equal(await managedAttachment(pathToFileURL(join(store, 'b'.repeat(40) + '.png')).href, store), null, '不存在的文件')
  assert.equal(await managedAttachment(pathToFileURL(join(scratch, 'secret.txt')).href, store), null, '目录外的文件')
  assert.equal(await managedAttachment(pathToFileURL(join(store, '..', 'secret.txt')).href, store), null, '穿越到上级')
  assert.equal(await managedAttachment(pathToFileURL(join(store, 'sub', good)).href, store), null, '子目录')
  assert.equal(await managedAttachment(pathToFileURL(join(store, 'notahash.png')).href, store), null, '文件名不是哈希')
  assert.equal(await managedAttachment('C:\Windows\win.ini', store), null, '不是 file URL')
  assert.equal(await managedAttachment('file://evil-host/share/' + good, store), null, 'UNC 远程主机')
  assert.equal(await managedAttachment(undefined, store), null)
  const linked = 'c'.repeat(40) + '.png'
  const linkable = await symlink(join(scratch, 'secret.txt'), join(store, linked)).then(() => true, () => false)
  if (linkable) assert.equal(await managedAttachment(pathToFileURL(join(store, linked)).href, store), null, '符号链接指向目录外')

  console.log('remote host security attacks ok')
} finally {
  await rm(scratch, { recursive: true, force: true }).catch(() => undefined)
}
