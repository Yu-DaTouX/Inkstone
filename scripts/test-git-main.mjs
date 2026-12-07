import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

async function runGitRuntime() {
  await build({
    entryPoints: ['src/main/git-runtime.ts'],
    outfile: 'out/test/git-runtime.mjs',
    bundle: true,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent'
  })
  const runtime = await import('../out/test/git-runtime.mjs')

  const good = Buffer.from('fake portable git payload '.repeat(2000))
  const bad = Buffer.from('tampered payload '.repeat(2000))
  const sha = (buffer) => createHash('sha256').update(buffer).digest('hex')

  const server = createServer((request, response) => {
    if (request.url === '/ok') return response.end(good)
    if (request.url === '/bad') return response.end(bad)
    response.statusCode = 500
    response.end('nope')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`

  const work = mkdtempSync(join(tmpdir(), 'yan-git-runtime-'))
  const pin = (github, mirror, payload = good) => ({ version: '0.0.0-test', size: payload.length, sha256: sha(good), github: `${base}${github}`, mirror: `${base}${mirror}` })
  const stubExtract = async (_file, stage) => {
    mkdirSync(join(stage, 'cmd'), { recursive: true })
    mkdirSync(join(stage, 'bin'), { recursive: true })
    writeFileSync(join(stage, 'cmd', 'git.exe'), 'x')
    writeFileSync(join(stage, 'bin', 'bash.exe'), 'x')
  }

  try {
    {
      const root = join(work, 'a', 'git')
      const phases = []
      const result = await runtime.installManagedGit({ root, pin: pin('/fail', '/ok'), extract: stubExtract, onProgress: (p) => phases.push(p.phase) })
      assert.equal(result.ok, true, JSON.stringify(result))
      assert.ok(['downloading', 'verifying', 'extracting', 'done'].every((phase) => phases.includes(phase)), `阶段：${phases}`)
      assert.ok(existsSync(join(root, 'cmd', 'git.exe')) && existsSync(join(root, 'bin', 'bash.exe')), '安装目录齐全')
      assert.equal(JSON.parse(readFileSync(join(root, 'install.json'), 'utf8')).version, '0.0.0-test')
      assert.equal(readdirSync(join(root, '..')).filter((name) => name.endsWith('.download.exe')).length, 0, '没有下载残留')
    }

    {
      const root = join(work, 'b', 'git')
      let extracted = false
      const result = await runtime.installManagedGit({ root, pin: pin('/bad', '/bad'), extract: async (...args) => { extracted = true; await stubExtract(...args) } })
      assert.equal(result.ok, false)
      assert.match(result.error ?? '', /下载失败/)
      assert.equal(extracted, false, '校验失败不能运行下载物')
      assert.equal(existsSync(root), false, '校验失败不能留下安装目录')
      assert.equal(readdirSync(join(root, '..')).filter((name) => name.endsWith('.download.exe')).length, 0)
    }

    {
      const root = join(work, 'c', 'git')
      let release
      const gate = new Promise((resolve) => { release = resolve })
      const first = runtime.installManagedGit({ root, pin: pin('/ok', '/ok'), extract: async (file, stage, signal) => { await Promise.race([gate, new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('已取消'))))]); await stubExtract(file, stage) } })
      await new Promise((resolve) => setTimeout(resolve, 300))
      const second = await runtime.installManagedGit({ root, pin: pin('/ok', '/ok'), extract: stubExtract })
      assert.equal(second.ok, false)
      assert.match(second.error ?? '', /已经在安装中/)
      runtime.cancelGitInstall()
      const result = await first
      assert.equal(result.ok, false)
      assert.match(result.error ?? '', /已取消/)
      assert.equal(existsSync(root), false, '取消后不留安装目录')
      release()
    }

    const before = process.env.PATH
    await runtime.refreshManagedGit(join(work, 'nonexistent'))
    assert.equal(process.env.PATH, before, '没装受管 Git 时不改 PATH')

    assert.equal(runtime.hasNonAscii('C:/Users/zhang/x'), false)
    assert.equal(runtime.hasNonAscii('C:/Users/张三/x'), true)
    const slashes = (value) => value.split(String.fromCharCode(92)).join('/')
    assert.equal(slashes(runtime.managedGitRootFor('C:/Users/zhang/.pi/agent/yan', 'D:/PD')), 'C:/Users/zhang/.pi/agent/yan/tools/git')
    assert.equal(slashes(runtime.managedGitRootFor('C:/Users/张三/.pi/agent/yan', 'D:/PD')), 'D:/PD/Inkstone/tools/git')
    assert.equal(slashes(runtime.managedGitRootFor('E:/inkstone-data/yan', 'D:/PD', 'E:/')), 'E:/inkstone-data/yan/tools/git')
    assert.equal(slashes(runtime.managedGitRootFor('E:/砚数据/yan', 'D:/PD', 'E:/')), 'E:/.inkstone-tools/git')

    console.log('git-runtime: ok')
  } finally {
    server.close()
    rmSync(work, { recursive: true, force: true })
  }
}

const NULL_CONFIG = process.platform === 'win32' ? 'NUL' : '/dev/null'
process.env.GIT_CONFIG_GLOBAL = NULL_CONFIG
process.env.GIT_CONFIG_SYSTEM = NULL_CONFIG
process.env.GIT_TERMINAL_PROMPT = '0'
process.env.GIT_AUTHOR_NAME = 'yan-test'
process.env.GIT_AUTHOR_EMAIL = 'yan-test@example.com'
process.env.GIT_COMMITTER_NAME = 'yan-test'
process.env.GIT_COMMITTER_EMAIL = 'yan-test@example.com'

async function compile(entry, outfile) {
  await build({ entryPoints: [entry], outfile, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  return import(pathToFileURL(outfile).href)
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

const PNG_A = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex')
const PNG_B = Buffer.from('89504e470d0a1a0a0000000d4948445200000002000000020806000000', 'hex')

async function runGitServices() {
  const dir = mkdtempSync(join(tmpdir(), 'inkstone-git-services-'))
  try {
    const policy = await compile('src/main/git-run-policy.ts', join(dir, 'policy.mjs'))
    const identity = await compile('src/main/git-remote-identity.ts', join(dir, 'identity.mjs'))
    const switching = await compile('src/main/git-branch-switch.ts', join(dir, 'switch.mjs'))
    const model = await compile('src/main/git-changes-model.ts', join(dir, 'model.mjs'))
    const inspect = await compile('src/main/git-inspect.ts', join(dir, 'inspect.mjs'))
    const service = await compile('src/main/git-service.ts', join(dir, 'service.mjs'))
    const actions = await compile('src/main/git-actions.ts', join(dir, 'actions.mjs'))

    const env = policy.sanitizedGitEnv({ PATH: 'p', GIT_DIR: '/x', git_index_file: 'i', GIT_SSH_COMMAND: 'ssh -i k', GIT_CONFIG_GLOBAL: 'g', GIT_CONFIG_PARAMETERS: "'core.pager'='evil'" }, { GIT_OPTIONAL_LOCKS: '0' })
    assert.equal(env.PATH, 'p')
    assert.equal(env.GIT_DIR, undefined)
    assert.equal(env.git_index_file, undefined)
    assert.equal(env.GIT_CONFIG_PARAMETERS, undefined)
    assert.equal(env.GIT_SSH_COMMAND, 'ssh -i k')
    assert.equal(env.GIT_CONFIG_GLOBAL, 'g')
    assert.equal(env.GIT_TERMINAL_PROMPT, '0')
    assert.equal(env.GIT_OPTIONAL_LOCKS, '0')

    let now = 1000
    const deadline = policy.createGitDeadline(500, () => now)
    assert.equal(policy.timeoutWithin(10_000, deadline), 500)
    now = 1300
    assert.equal(policy.timeoutWithin(100, deadline), 100)
    assert.equal(policy.timeoutWithin(10_000, deadline), 200)
    now = 1600
    assert.equal(deadline.expired(), true)
    assert.equal(policy.timeoutWithin(10_000, deadline), 0)
    assert.equal(policy.classifyGitRunError({ enoent: true, cwdExists: false }), 'CWD_MISSING')
    assert.equal(policy.classifyGitRunError({ enoent: true, cwdExists: true }), 'GIT_MISSING')
    assert.equal(policy.classifyGitRunError({ timedOut: true, deadlineExpired: true }), 'DEADLINE_EXCEEDED')
    assert.equal(policy.classifyGitRunError({ timedOut: true }), 'GIT_TIMEOUT')
    assert.equal(policy.classifyGitRunError({ outputLimit: true }), 'OUTPUT_LIMIT')
    assert.equal(policy.classifyGitRunError({ stderr: 'fatal: not a git repository (or any of the parent directories)' }), 'NOT_A_REPO')
    assert.equal(policy.classifyGitRunError({ stderr: 'boom' }), 'QUERY_FAILED')

    const expired = policy.createGitDeadline(0)
    const late = await service.gitRun(dir, ['--version'], { allowFailure: true, deadline: expired })
    assert.equal(late.ok, false)
    assert.equal(late.code, 'DEADLINE_EXCEEDED')
    const notRepo = await service.gitRun(dir, ['rev-parse', '--show-toplevel'], { allowFailure: true })
    assert.equal(notRepo.code, 'NOT_A_REPO')
    process.env.GIT_DIR = join(dir, 'nowhere')
    const leaked = await service.gitRun(dir, ['--version'], { allowFailure: true })
    delete process.env.GIT_DIR
    assert.equal(leaked.ok, true)
    const capped = await service.gitRun(dir, ['stripspace'], { allowFailure: true, stdin: 'line\n'.repeat(40_000), maxBuffer: 4096 })
    assert.equal(capped.ok, false)
    assert.equal(capped.code, 'OUTPUT_LIMIT')
    assert.ok(Buffer.byteLength(capped.stdout) + Buffer.byteLength(capped.stderr) <= 4096)
    await assert.rejects(service.gitRun(dir, ['stripspace'], { stdin: 'line\n'.repeat(40_000), maxBuffer: 4096 }), (error) => error.code === 'OUTPUT_LIMIT')
    const wide = `${'中'.repeat(100_000)}\n`
    const echoed = await service.gitRun(dir, ['stripspace'], { allowFailure: true, stdin: wide })
    assert.equal(echoed.ok, true)
    assert.equal(echoed.stdout, wide)

    assert.deepEqual(identity.parseRemoteUrl('https://github.com/Owner/Repo.git'), { host: 'github.com', owner: 'Owner', name: 'Repo' })
    assert.deepEqual(identity.parseRemoteUrl('git@github.com:owner/repo.git'), { host: 'github.com', owner: 'owner', name: 'repo' })
    assert.deepEqual(identity.parseRemoteUrl('ssh://git@gitlab.example.com:2222/group/sub/proj.git'), { host: 'gitlab.example.com', owner: 'group/sub', name: 'proj' })
    assert.deepEqual(identity.parseRemoteUrl('https://user:token@github.com/o/r'), { host: 'github.com', owner: 'o', name: 'r' })
    assert.equal(identity.parseRemoteUrl('C:\\repos\\thing'), null)
    assert.equal(identity.parseRemoteUrl('https://github.com/only'), null)
    const lru = new identity.LruCache(2)
    lru.set('a', 1)
    lru.set('b', 2)
    lru.get('a')
    lru.set('c', 3)
    assert.equal(lru.has('b'), false)
    assert.equal(lru.has('a'), true)
    assert.equal(lru.size, 2)

    assert.deepEqual(switching.checkSwitch({ unmerged: false, dirty: [], targetChanged: null }), { blocked: false, paths: [] })
    assert.equal(switching.checkSwitch({ unmerged: true, dirty: [], targetChanged: [] }).reason, 'unmerged')
    assert.equal(switching.checkSwitch({ unmerged: false, dirty: ['a.txt'], targetChanged: null }).reason, 'unknown')
    assert.equal(switching.checkSwitch({ unmerged: false, dirty: ['a.txt'], targetChanged: ['b.txt'] }).blocked, false)
    assert.deepEqual(switching.checkSwitch({ unmerged: false, dirty: ['a.txt', 'c.txt'], targetChanged: ['a.txt'] }).paths, ['a.txt'])
    assert.equal(switching.checkSwitch({ unmerged: false, dirty: ['src'], targetChanged: ['src/x.ts'] }).blocked, true)
    assert.equal(switching.checkSwitch({ unmerged: false, dirty: ['lib/x/y.ts'], targetChanged: ['lib'] }).blocked, true)
    assert.equal(switching.checkSwitch({ unmerged: false, dirty: ['A.txt'], targetChanged: ['a.txt'], caseInsensitive: true }).blocked, true)
    assert.equal(switching.checkSwitch({ unmerged: false, dirty: ['A.txt'], targetChanged: ['a.txt'] }).blocked, false)

    assert.deepEqual(model.normalizeChangesScope(undefined), { kind: 'working' })
    assert.deepEqual(model.normalizeChangesScope('branch'), { kind: 'branch' })
    assert.deepEqual(model.normalizeChangesScope({ kind: 'branch', base: 'origin/main' }), { kind: 'branch', base: 'origin/main' })
    assert.equal(model.normalizeChangesScope({ kind: 'branch', base: '--output=x' }), null)
    assert.equal(model.normalizeChangesScope({ kind: 'branch', base: 'a..b' }), null)
    assert.deepEqual(model.normalizeChangesScope('commit:ABCDEF1'), { kind: 'commit', sha: 'abcdef1' })
    assert.equal(model.normalizeChangesScope({ kind: 'commit', sha: 'HEAD;rm' }), null)
    assert.equal(model.normalizeChangesScope({ kind: 'nope' }), null)
    assert.deepEqual(model.baseCandidates(undefined, 'origin/trunk'), ['origin/trunk', 'origin/main', 'origin/master', 'main', 'master'])
    assert.deepEqual(model.baseCandidates('dev', 'origin/trunk'), ['dev'])
    assert.deepEqual(model.parseNameStatus('M\0a.txt\0A\0dir/b.txt\0'), [{ status: 'M', path: 'a.txt' }, { status: 'A', path: 'dir/b.txt' }])
    const raw = 'diff --git a/a b/a\n+1\ndiff --git a/b b/b\n+2\n'
    assert.deepEqual(model.splitPatch(raw), ['diff --git a/a b/a\n+1\n', 'diff --git a/b b/b\n+2\n'])
    assert.deepEqual(model.splitPatch(''), [])
    const available = new Map([
      ['a', 'x'.repeat(600)],
      ['b', 'y'.repeat(600)],
      ['c', 'diff --git a/c b/c\nBinary files a/c and b/c differ\n'],
      ['d', 'z'.repeat(50)]
    ])
    const allocated = model.allocatePatches(['a', 'b', 'c', 'd', 'e'], available, { totalBytes: 1000, maxFiles: 300, singleFileBytes: 5000 })
    assert.equal(allocated.patches.a.state, 'inline')
    assert.equal(allocated.patches.b.state, 'deferred')
    assert.equal(allocated.patches.c.state, 'binary')
    assert.equal(allocated.patches.d.state, 'inline')
    assert.equal(allocated.patches.e.state, 'deferred')
    assert.equal(model.allocatePatches(['a'], available, { totalBytes: 10_000, maxFiles: 300, singleFileBytes: 100 }).patches.a.state, 'too-large')
    assert.equal(model.allocatePatches(['a', 'd'], available, { totalBytes: 10_000, maxFiles: 1, singleFileBytes: 5000 }).patches.d.state, 'deferred')
    assert.equal(model.imageMimeOf('x/LOGO.PNG'), 'image/png')
    assert.equal(model.imageMimeOf('x.txt'), null)

    const repo = join(dir, 'repo')
    mkdirSync(repo)
    git(repo, ['init', '-q', '-b', 'main'])
    git(repo, ['config', 'core.autocrlf', 'false'])
    writeFileSync(join(repo, 'a.txt'), 'one\n')
    writeFileSync(join(repo, 'c.txt'), 'c\n')
    writeFileSync(join(repo, '中文 文件.txt'), '第一行\n')
    writeFileSync(join(repo, 'logo.png'), PNG_A)
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-q', '-m', 'base'])
    git(repo, ['switch', '-q', '-c', 'feature'])
    writeFileSync(join(repo, 'a.txt'), 'one\ntwo\n')
    writeFileSync(join(repo, 'logo.png'), PNG_B)
    git(repo, ['commit', '-q', '-am', 'feature work'])
    const featureSha = git(repo, ['rev-parse', 'HEAD']).trim()
    writeFileSync(join(repo, 'new.txt'), 'fresh\n')
    writeFileSync(join(repo, 'c.txt'), 'c\nc2\n')
    writeFileSync(join(repo, '中文 文件.txt'), '第一行\n改过的第二行\n')

    const realRepo = realpathSync(repo)
    const authorize = async (cwd) => ({ ok: true, cwd })
    const working = await inspect.readChanges(repo, authorize, { patches: true })
    assert.equal(working.ok, true)
    assert.equal(working.scopeKind, 'working')
    assert.deepEqual(working.files.map((file) => file.path).sort(), ['c.txt', 'new.txt', '中文 文件.txt'])
    assert.equal(working.patches['c.txt'].state, 'inline')
    assert.match(working.patches['c.txt'].patch, /\+c2/)
    assert.equal(working.patches['new.txt'].state, 'inline')
    assert.equal(
      working.patches['中文 文件.txt'].state,
      'inline',
      `中文+空格路径必须拿到内联补丁（实际 ${JSON.stringify(working.patches['中文 文件.txt'])}）`
    )
    assert.match(working.patches['中文 文件.txt'].patch, /\+改过的第二行/)

    const branch = await inspect.readChanges(repo, authorize, { scope: { kind: 'branch', base: 'main' }, patches: true })
    assert.equal(branch.ok, true, branch.error)
    assert.equal(branch.scopeKind, 'branch')
    assert.equal(branch.baseRef, 'main')
    assert.deepEqual(branch.files.map((file) => file.path).sort(), ['a.txt', 'c.txt', 'logo.png', 'new.txt', '中文 文件.txt'])
    assert.equal(branch.patches['logo.png'].state, 'binary')
    assert.match(branch.patches['a.txt'].patch, /\+two/)
    assert.equal(branch.patches['中文 文件.txt'].state, 'inline')
    assert.equal(branch.added >= 3, true)

    const autoBase = await inspect.readChanges(repo, authorize, { scope: { kind: 'branch' } })
    assert.equal(autoBase.baseRef, 'main')

    const commit = await inspect.readChanges(repo, authorize, { scope: { kind: 'commit', sha: featureSha } })
    assert.equal(commit.ok, true, commit.error)
    assert.equal(commit.targetSha, featureSha)
    assert.deepEqual(commit.files.map((file) => file.path).sort(), ['a.txt', 'logo.png'])

    const root = await inspect.readChanges(repo, authorize, { scope: { kind: 'commit', sha: git(repo, ['rev-parse', 'main']).trim() } })
    assert.equal(root.baseSha, null)
    assert.deepEqual(root.files.map((file) => file.path).sort(), ['a.txt', 'c.txt', 'logo.png', '中文 文件.txt'])

    const badScope = await inspect.readChanges(repo, authorize, { scope: { kind: 'commit', sha: 'zzz' } })
    assert.equal(badScope.ok, false)
    const missingBase = await inspect.readChanges(repo, authorize, { scope: { kind: 'branch', base: 'nope' } })
    assert.equal(missingBase.ok, false)

    const lazy = await inspect.readFileDiff(repo, 'a.txt', authorize, { scope: { kind: 'commit', sha: featureSha } })
    assert.equal(lazy.ok, true)
    assert.match(lazy.patch, /\+two/)
    const lazyUntracked = await inspect.readFileDiff(repo, 'new.txt', authorize, { scope: { kind: 'branch', base: 'main' } })
    assert.equal(lazyUntracked.untracked, true)

    const images = await inspect.readFileDiff(repo, 'logo.png', authorize, { scope: { kind: 'commit', sha: featureSha }, images: true })
    assert.equal(images.ok, true)
    assert.equal(images.image.before.dataUrl, `data:image/png;base64,${PNG_A.toString('base64')}`)
    assert.equal(images.image.after.dataUrl, `data:image/png;base64,${PNG_B.toString('base64')}`)
    writeFileSync(join(repo, 'logo.png'), PNG_A)
    const workingImage = await inspect.readFileDiff(repo, 'logo.png', authorize, { images: true })
    assert.equal(workingImage.image.before.dataUrl, `data:image/png;base64,${PNG_B.toString('base64')}`)
    assert.equal(workingImage.image.after.dataUrl, `data:image/png;base64,${PNG_A.toString('base64')}`)
    git(repo, ['checkout', '-q', '--', 'logo.png'])

    const commitContents = await inspect.readFileDiff(repo, 'a.txt', authorize, { scope: { kind: 'commit', sha: featureSha }, contents: true })
    assert.deepEqual(commitContents.contents, { before: 'one\n', after: 'one\ntwo\n' }, '提交范围读取父提交与该提交的全文')
    const branchContents = await inspect.readFileDiff(repo, 'a.txt', authorize, { scope: { kind: 'branch', base: 'main' }, contents: true })
    assert.deepEqual(branchContents.contents, { before: 'one\n', after: 'one\ntwo\n' }, '分支范围读取基线与工作区全文')
    const unstagedContents = await inspect.readFileDiff(repo, 'c.txt', authorize, { contents: true })
    assert.deepEqual(unstagedContents.contents, { before: 'c\n', after: 'c\nc2\n' }, '未暂存改动读取索引与工作区全文')
    const withoutFlag = await inspect.readFileDiff(repo, 'c.txt', authorize)
    assert.equal(withoutFlag.contents, undefined, '不请求时不读全文')
    git(repo, ['add', 'c.txt'])
    const stagedContents = await inspect.readFileDiff(repo, 'c.txt', authorize, { contents: true })
    assert.deepEqual(stagedContents.contents, { before: 'c\n', after: 'c\nc2\n' }, '已暂存改动读取 HEAD 与索引全文')
    writeFileSync(join(repo, 'c.txt'), 'c\nc2\nc3\n')
    const mixedContents = await inspect.readFileDiff(repo, 'c.txt', authorize, { contents: true })
    assert.equal(mixedContents.ok, true)
    assert.equal(mixedContents.contents, undefined, '暂存与未暂存并存时退回只显示补丁')
    git(repo, ['reset', '-q', '--', 'c.txt'])
    const beforeWhitespace = readFileSync(join(repo, 'c.txt'), 'utf8')
    writeFileSync(join(repo, 'c.txt'), '  c\n')
    const spaced = await inspect.readFileDiff(repo, 'c.txt', authorize)
    assert.match(spaced.patch, /\+  c/, '默认显示只改缩进的行')
    const ignored = await inspect.readFileDiff(repo, 'c.txt', authorize, { ignoreWhitespace: true })
    assert.equal(ignored.ok, true)
    assert.doesNotMatch(ignored.patch, /^[+-]  ?c$/m, '忽略空白时不显示只改缩进的行')
    const prefilled = await inspect.readChanges(repo, authorize, { patches: true, ignoreWhitespace: true })
    assert.doesNotMatch(prefilled.patches?.['c.txt']?.patch ?? '', /^[+-]  ?c$/m, '预填补丁同样忽略空白')
    writeFileSync(join(repo, 'c.txt'), beforeWhitespace)
    writeFileSync(join(repo, 'c.txt'), 'c\nc2\n')
    const untrackedContents = await inspect.readFileDiff(repo, 'new.txt', authorize, { contents: true })
    assert.equal(untrackedContents.contents, undefined, '未跟踪文件不读全文')
    const rootContents = await inspect.readFileDiff(repo, 'a.txt', authorize, { scope: { kind: 'commit', sha: git(repo, ['rev-parse', 'main']).trim() }, contents: true })
    assert.equal(rootContents.contents, undefined, '根提交的新增文件不读全文')
    writeFileSync(join(repo, 'a.txt'), `${'y'.repeat(1_100_000)}\none\ntwo\n`)
    const bigContents = await inspect.readFileDiff(repo, 'a.txt', authorize, { contents: true })
    assert.equal(bigContents.ok, true)
    assert.equal(bigContents.contents, undefined, '超过全文上限时退回只显示补丁')
    git(repo, ['checkout', '-q', '--', 'a.txt'])
    const outside = await inspect.readFileDiff(repo, '../a.txt', authorize, { contents: true })
    assert.equal(outside.ok, false, '仓库外路径拒绝')
    assert.equal(outside.contents, undefined)

    git(repo, ['remote', 'add', 'origin', 'git@github.com:inkstone/demo.git'])
    const first = await identity.readRemoteIdentity(realRepo)
    assert.deepEqual(first, { host: 'github.com', owner: 'inkstone', name: 'demo', remote: 'origin' })
    git(repo, ['remote', 'set-url', 'origin', 'https://github.com/inkstone/other.git'])
    assert.equal((await identity.readRemoteIdentity(realRepo)).name, 'demo')
    assert.equal((await identity.readRemoteIdentity(realRepo, { refresh: true })).name, 'other')

    const expected = await service.readExpected(realRepo)

    const digestBefore = await service.readExpected(realRepo)
    const snapshot = await service.readRepoSnapshot(await service.resolveRepo(realRepo))
    assert.equal(
      snapshot.expected.statusDigest,
      digestBefore.statusDigest,
      '合并读取与单独读取的 statusDigest 必须一致（否则 commit 的「工作区状态」守卫失效）'
    )
    assert.notEqual(digestBefore.statusDigest, '0000000000000000')
    writeFileSync(join(repo, 'digest-probe.txt'), 'probe\n')
    const digestAfter = await service.readExpected(realRepo)
    assert.notEqual(
      digestBefore.statusDigest,
      digestAfter.statusDigest,
      '工作区多了一个未跟踪文件，statusDigest 必须变（否则 commit 的「工作区状态」守卫恒等）'
    )
    assert.equal(digestBefore.indexDigest, digestAfter.indexDigest, '只多未跟踪文件时暂存区摘要不变')
    rmSync(join(repo, 'digest-probe.txt'), { force: true })

    const blocked = await actions.runGitAction({ requestId: 'r1', cwd: repo, kind: 'switch-branch', branch: 'main', expected })
    assert.equal(blocked.ok, true, JSON.stringify(blocked.failure))
    git(repo, ['switch', '-q', 'feature'])
    writeFileSync(join(repo, 'a.txt'), 'local edit\n')
    const overlap = await actions.runGitAction({ requestId: 'r2', cwd: repo, kind: 'switch-branch', branch: 'main', expected: await service.readExpected(realRepo) })
    assert.equal(overlap.ok, false)
    assert.equal(overlap.failure.code, 'dirty-blocks-switch')
    assert.match(overlap.failure.detail, /a\.txt/)
    assert.equal(git(repo, ['branch', '--show-current']).trim(), 'feature')

    console.log('test-git-services: 全部通过')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

await runGitRuntime()
await runGitServices()

