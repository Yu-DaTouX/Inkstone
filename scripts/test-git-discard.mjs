import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const NULL_CONFIG = process.platform === 'win32' ? 'NUL' : '/dev/null'
process.env.GIT_CONFIG_GLOBAL = NULL_CONFIG
process.env.GIT_CONFIG_SYSTEM = NULL_CONFIG
process.env.GIT_TERMINAL_PROMPT = '0'
process.env.YAN_GIT_READ_HOST = '0'
process.env.GIT_AUTHOR_NAME = 'yan-test'
process.env.GIT_AUTHOR_EMAIL = 'yan-test@example.com'
process.env.GIT_COMMITTER_NAME = 'yan-test'
process.env.GIT_COMMITTER_EMAIL = 'yan-test@example.com'

const dir = mkdtempSync(join(tmpdir(), 'yan-git-discard-'))
const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

try {
  const outfile = join(dir, 'actions.mjs')
  await build({
    stdin: { contents: `export * from './src/main/git-actions.ts'; export { registerGitIpc } from './src/main/ipc/git-ipc.ts'`, resolveDir: process.cwd() },
    outfile, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent', external: ['electron']
  })
  const actions = await import(pathToFileURL(outfile).href)
  const handlers = new Map()
  actions.registerGitIpc({ handle: (name, fn) => handlers.set(name, fn) }, { authorizeReadCwd: async (cwd) => ({ ok: true, cwd }) })
  const act = handlers.get('yan:git:action')
  const repo = realpathSync(mkdtempSync(join(dir, 'repo-')))
  git(repo, ['init', '-q', '-b', 'main'])
  writeFileSync(join(repo, 'a.txt'), 'A1\n')
  writeFileSync(join(repo, 'b[1].txt'), 'B1\n')
  writeFileSync(join(repo, 'b1.txt'), 'other\n')
  mkdirSync(join(repo, 'dir'))
  writeFileSync(join(repo, 'dir', 'c.txt'), 'C1\n')
  git(repo, ['add', '-A'])
  git(repo, ['commit', '-q', '-m', 'init'])

  writeFileSync(join(repo, 'a.txt'), 'A2\n')
  git(repo, ['add', 'a.txt'])
  writeFileSync(join(repo, 'a.txt'), 'A3\n')
  writeFileSync(join(repo, 'b[1].txt'), 'B2\n')
  writeFileSync(join(repo, 'b1.txt'), 'other changed\n')
  rmSync(join(repo, 'dir', 'c.txt'))
  writeFileSync(join(repo, 'new.txt'), 'N\n')
  writeFileSync(join(repo, 'staged-new.txt'), 'S\n')
  git(repo, ['add', 'staged-new.txt'])

  const preview = async (paths, cwd = repo) => {
    const base = { requestId: 'd', cwd, root: cwd, paths, expected: await actions.readExpected(cwd) }
    const result = await act({ ...base, kind: 'prepare-discard' })
    if (!result.ok) return result
    assert.ok(result.discardConfirmation)
    return { ok: true, request: { ...base, kind: 'discard', confirmation: result.discardConfirmation } }
  }
  const capture = async (paths, cwd) => {
    const result = await preview(paths, cwd)
    assert.ok(result.ok, JSON.stringify(result.failure))
    return result.request
  }
  const run = async (paths, cwd) => act(await capture(paths, cwd))
  const assertStale = async (request) => {
    const result = await act(request)
    assert.equal(result.ok, false, JSON.stringify(result))
    assert.equal(result.failure.code, 'stale')
  }

  const first = await capture(['a.txt'])
  await assertStale({ ...first, confirmation: undefined })
  const stale = await act({ ...first, expected: { head: null, indexDigest: 'x', statusDigest: 'y' } })
  assert.equal(stale.ok, false, '状态过期时不撤销')
  assert.equal(stale.failure.code, 'stale')
  assert.equal(readFileSync(join(repo, 'a.txt'), 'utf8'), 'A3\n')

  writeFileSync(join(repo, 'a.txt'), 'A4\n')
  assert.deepEqual(await actions.readExpected(repo), first.expected, '暂存后工作区再改，原本的 expected 不变')
  await assertStale(first)
  assert.equal(readFileSync(join(repo, 'a.txt'), 'utf8'), 'A4\n')
  assert.equal(git(repo, ['show', ':a.txt']), 'A2\n', '拒绝时暂存内容不变')

  const modified = await run(['a.txt'])
  assert.equal(modified.ok, true, JSON.stringify(modified.failure))
  assert.equal(readFileSync(join(repo, 'a.txt'), 'utf8'), 'A1\n', '已暂存又改过的文件回到 HEAD')
  assert.equal(git(repo, ['diff', '--cached', '--name-only']).includes('a.txt'), false, '暂存区里的改动也撤掉')

  const beforeSave = await capture(['b[1].txt'])
  writeFileSync(join(repo, 'b[1].txt'), 'B3\n')
  assert.deepEqual(await actions.readExpected(repo), beforeSave.expected)
  await assertStale(beforeSave)
  assert.equal(readFileSync(join(repo, 'b[1].txt'), 'utf8'), 'B3\n', '未暂存的同长度二次编辑保留')
  assert.equal((await run(['b[1].txt'])).ok, true)
  assert.equal(readFileSync(join(repo, 'b[1].txt'), 'utf8'), 'B1\n')
  assert.equal(readFileSync(join(repo, 'b1.txt'), 'utf8'), 'other changed\n', '方括号按字面匹配，不误伤 b1.txt')

  assert.equal((await run(['dir/c.txt'])).ok, true)
  assert.equal(readFileSync(join(repo, 'dir', 'c.txt'), 'utf8'), 'C1\n', '删除的文件恢复')

  const newFile = await capture(['new.txt', 'staged-new.txt'])
  writeFileSync(join(repo, 'new.txt'), 'M\n')
  assert.deepEqual(await actions.readExpected(repo), newFile.expected)
  await assertStale(newFile)
  assert.equal(readFileSync(join(repo, 'new.txt'), 'utf8'), 'M\n', '未跟踪文件二次保存后不删除')
  assert.equal(git(repo, ['show', ':staged-new.txt']), 'S\n', '批量撤销先验证全部目标')
  const onlyNew = await capture(['new.txt'])
  await assertStale({ ...onlyNew, paths: ['staged-new.txt'] })
  git(repo, ['add', 'b1.txt'])
  await assertStale(onlyNew)
  await assertStale({ ...onlyNew, expected: await actions.readExpected(repo) })
  assert.equal(readFileSync(join(repo, 'new.txt'), 'utf8'), 'M\n', '自动刷新后不能换用新 expected')
  git(repo, ['restore', '--staged', '--', 'b1.txt'])
  assert.equal((await run(['new.txt', 'staged-new.txt'])).ok, true)
  assert.equal(existsSync(join(repo, 'new.txt')), false, '未跟踪的新文件被删除')
  assert.equal(existsSync(join(repo, 'staged-new.txt')), false, '已暂存的新文件被删除')
  assert.equal(git(repo, ['status', '--porcelain']).trim(), 'M b1.txt', '只剩没撤销的文件')

  git(repo, ['mv', 'dir/c.txt', 'moved.txt'])
  const renamed = ['moved.txt', 'dir/c.txt']
  writeFileSync(join(repo, 'moved.txt'), 'C2\n')
  const move = await capture(renamed)
  writeFileSync(join(repo, 'moved.txt'), 'C3\n')
  assert.deepEqual(await actions.readExpected(repo), move.expected)
  await assertStale(move)
  assert.equal(readFileSync(join(repo, 'moved.txt'), 'utf8'), 'C3\n')
  assert.equal(existsSync(join(repo, 'dir/c.txt')), false)
  const missingSource = await capture(renamed)
  writeFileSync(join(repo, 'dir/c.txt'), 'independent\n')
  await assertStale(missingSource)
  await assertStale(await capture(renamed))
  assert.equal(readFileSync(join(repo, 'dir/c.txt'), 'utf8'), 'independent\n', '重命名原路径被复用，拒绝覆盖')
  rmSync(join(repo, 'dir/c.txt'))
  assert.equal((await run(renamed)).ok, true)
  assert.equal(readFileSync(join(repo, 'dir/c.txt'), 'utf8'), 'C1\n')
  assert.equal(existsSync(join(repo, 'moved.txt')), false)

  const outside = await preview(['../escape.txt'])
  assert.equal(outside.ok, false, '越出仓库的路径被拒绝')

  assert.equal((await preview(['a.txt', '../escape.txt'])).ok, false, '不丢弃非法路径后继续执行')
  assert.equal((await preview(['dir'])).ok, false, '目录不能确认为文件')
  const link = join(repo, 'link')
  symlinkSync(join(repo, 'dir'), link, process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal((await preview(['link/c.txt'])).ok, false, '拒绝跟随父目录链接')
  unlinkSync(link)
  writeFileSync(join(repo, 'large.bin'), '')
  truncateSync(join(repo, 'large.bin'), 64 * 1024 * 1024 + 1)
  assert.equal((await preview(['large.bin'])).ok, false, '超出读取上限时不生成确认')
  assert.ok((await preview(['b1.txt'])).ok, '未选择的大文件不影响确认')
  rmSync(join(repo, 'large.bin'))

  actions.configureWriteContext({ hasRunningTask: () => true })
  const busy = await run(['b1.txt'])
  assert.equal(busy.ok, false)
  assert.equal(busy.failure.code, 'busy', '有任务在跑时不撤销')
  assert.equal(readFileSync(join(repo, 'b1.txt'), 'utf8'), 'other changed\n')
  actions.configureWriteContext({})

  const unborn = realpathSync(mkdtempSync(join(dir, 'unborn-')))
  git(unborn, ['init', '-q', '-b', 'main'])
  writeFileSync(join(unborn, 'x.txt'), 'X\n')
  const typeChange = await capture(['x.txt'], unborn)
  rmSync(join(unborn, 'x.txt'))
  mkdirSync(join(unborn, 'x.txt'))
  writeFileSync(join(unborn, 'x.txt', 'child.txt'), 'keep')
  await assertStale(typeChange)
  assert.equal(readFileSync(join(unborn, 'x.txt', 'child.txt'), 'utf8'), 'keep', '确认后文件换成目录不删除')
  rmSync(join(unborn, 'x.txt'), { recursive: true })
  writeFileSync(join(unborn, 'x.txt'), 'X\n')
  const secondRepo = realpathSync(mkdtempSync(join(dir, 'other-')))
  git(secondRepo, ['init', '-q', '-b', 'main'])
  writeFileSync(join(secondRepo, 'x.txt'), 'X\n')
  const original = await capture(['x.txt'], unborn)
  assert.deepEqual(await actions.readExpected(secondRepo), original.expected)
  await assertStale({ ...original, cwd: secondRepo, root: secondRepo })
  assert.equal(readFileSync(join(secondRepo, 'x.txt'), 'utf8'), 'X\n', '另一仓库同名同内容文件不能被撤销')
  const fresh = await act(original)
  assert.equal(fresh.ok, true, JSON.stringify(fresh.failure))
  assert.equal(existsSync(join(unborn, 'x.txt')), false, '还没有提交的仓库里撤销新文件')

  rmSync(join(repo, 'a.txt'))
  mkdirSync(join(repo, 'a.txt'))
  writeFileSync(join(repo, 'a.txt/child.txt'), 'staged child\n')
  git(repo, ['add', '-A', '--', 'a.txt'])
  rmSync(join(repo, 'a.txt'), { recursive: true })
  await assertStale(await capture(['a.txt']))
  assert.equal(git(repo, ['show', ':a.txt/child.txt']), 'staged child\n', '恢复已删除文件不能递归清除暂存的同名目录')

  console.log('test-git-discard: 全部通过')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
