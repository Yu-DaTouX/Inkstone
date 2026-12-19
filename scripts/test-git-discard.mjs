import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const NULL_CONFIG = process.platform === 'win32' ? 'NUL' : '/dev/null'
process.env.GIT_CONFIG_GLOBAL = NULL_CONFIG
process.env.GIT_CONFIG_SYSTEM = NULL_CONFIG
process.env.GIT_TERMINAL_PROMPT = '0'
process.env.GIT_AUTHOR_NAME = 'yan-test'
process.env.GIT_AUTHOR_EMAIL = 'yan-test@example.com'
process.env.GIT_COMMITTER_NAME = 'yan-test'
process.env.GIT_COMMITTER_EMAIL = 'yan-test@example.com'

const dir = mkdtempSync(join(tmpdir(), 'yan-git-discard-'))
const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

try {
  const outfile = join(dir, 'actions.mjs')
  await build({ entryPoints: ['src/main/git-actions.ts'], outfile, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  const actions = await import(pathToFileURL(outfile).href)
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

  const run = async (paths, expected) => actions.runGitAction({ requestId: 'd', cwd: repo, kind: 'discard', paths, expected: expected ?? await actions.readExpected(repo) })

  const stale = await run(['a.txt'], { head: null, indexDigest: 'x', statusDigest: 'y' })
  assert.equal(stale.ok, false, '状态过期时不撤销')
  assert.equal(stale.failure.code, 'stale')
  assert.equal(readFileSync(join(repo, 'a.txt'), 'utf8'), 'A3\n')

  const modified = await run(['a.txt'])
  assert.equal(modified.ok, true, JSON.stringify(modified.failure))
  assert.equal(readFileSync(join(repo, 'a.txt'), 'utf8'), 'A1\n', '已暂存又改过的文件回到 HEAD')
  assert.equal(git(repo, ['diff', '--cached', '--name-only']).includes('a.txt'), false, '暂存区里的改动也撤掉')

  assert.equal((await run(['b[1].txt'])).ok, true)
  assert.equal(readFileSync(join(repo, 'b[1].txt'), 'utf8'), 'B1\n')
  assert.equal(readFileSync(join(repo, 'b1.txt'), 'utf8'), 'other changed\n', '方括号按字面匹配，不误伤 b1.txt')

  assert.equal((await run(['dir/c.txt'])).ok, true)
  assert.equal(readFileSync(join(repo, 'dir', 'c.txt'), 'utf8'), 'C1\n', '删除的文件恢复')

  assert.equal((await run(['new.txt', 'staged-new.txt'])).ok, true)
  assert.equal(existsSync(join(repo, 'new.txt')), false, '未跟踪的新文件被删除')
  assert.equal(existsSync(join(repo, 'staged-new.txt')), false, '已暂存的新文件被删除')
  assert.equal(git(repo, ['status', '--porcelain']).trim(), 'M b1.txt', '只剩没撤销的文件')

  const outside = await run(['../escape.txt'])
  assert.equal(outside.ok, false, '越出仓库的路径被拒绝')

  actions.configureWriteContext({ hasRunningTask: () => true })
  const busy = await run(['b1.txt'])
  assert.equal(busy.ok, false)
  assert.equal(busy.failure.code, 'busy', '有任务在跑时不撤销')
  assert.equal(readFileSync(join(repo, 'b1.txt'), 'utf8'), 'other changed\n')
  actions.configureWriteContext({})

  const unborn = realpathSync(mkdtempSync(join(dir, 'unborn-')))
  git(unborn, ['init', '-q', '-b', 'main'])
  writeFileSync(join(unborn, 'x.txt'), 'X\n')
  const fresh = await actions.runGitAction({ requestId: 'u', cwd: unborn, kind: 'discard', paths: ['x.txt'], expected: await actions.readExpected(unborn) })
  assert.equal(fresh.ok, true, JSON.stringify(fresh.failure))
  assert.equal(existsSync(join(unborn, 'x.txt')), false, '还没有提交的仓库里撤销新文件')

  console.log('test-git-discard: 全部通过')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
