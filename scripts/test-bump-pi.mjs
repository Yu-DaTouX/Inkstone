#!/usr/bin/env node
import './lib/test-isolate.mjs'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { withTestDir } from './lib/test-env.mjs'
import { runSuite } from './lib/test-suite.mjs'
import { assertCleanCheckout, parseBumpArgs, resolvePushedCommit, trackedBranch } from './bump-pi.mjs'

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const throwsWith = (fn, pattern) => { try { fn() } catch (error) { return pattern.test(error.message) } return false }

await runSuite(import.meta.url, async (ok) => {
  ok(parseBumpArgs([]).ref === 'origin/main' && !parseBumpArgs([]).check, '缺省升级到 fork 的 origin/main')
  ok(trackedBranch() === 'main' && parseBumpArgs([], 'release').ref === 'origin/release', '缺省分支取自 .gitmodules 的 branch')
  ok(parseBumpArgs(['abc123', '--skip-tests']).ref === 'abc123' && parseBumpArgs(['abc123', '--skip-tests']).skipTests, '可指定提交并跳过兼容测试')
  ok(parseBumpArgs(['--check']).check, '--check 只核对指针')
  ok(throwsWith(() => parseBumpArgs(['--force']), /不认识/) && throwsWith(() => parseBumpArgs(['a', 'b']), /只能指定一个/), '拒绝未知参数和多个提交')

  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  ok(pkg.scripts['bump:pi'] === 'node scripts/bump-pi.mjs', 'npm run bump:pi 指向升级脚本')
  const gitmodules = readFileSync('.gitmodules', 'utf8')
  ok(/path = vendor\/pi/.test(gitmodules) && /url = https:\/\/github\.com\/Yu-DaTouX\/pi/.test(gitmodules) && /branch = main/.test(gitmodules), 'pi fork 以子模块 vendor/pi 接入')
  const workflow = readFileSync('.github/workflows/release-windows.yml', 'utf8')
  ok(!workflow.includes('PI_FORK_REF') && workflow.includes('submodule update --init --depth 1 vendor/pi'), '发布流程检出子模块记录的提交，不再另写固定提交')

  await withTestDir('inkstone-bump-pi-', async (scratch) => {
    const remote = join(scratch, 'remote.git')
    const seed = join(scratch, 'seed')
    git(scratch, 'init', '--quiet', '--bare', '--initial-branch=main', remote)
    git(scratch, 'init', '--quiet', '--initial-branch=main', seed)
    writeFileSync(join(seed, 'a.txt'), '1\n')
    git(seed, 'add', 'a.txt')
    git(seed, 'commit', '--quiet', '-m', 'one')
    git(seed, 'remote', 'add', 'origin', remote)
    git(seed, 'push', '--quiet', 'origin', 'main')
    const clone = join(scratch, 'clone')
    git(scratch, 'clone', '--quiet', remote, clone)

    const pushed = git(seed, 'rev-parse', 'HEAD')
    ok(resolvePushedCommit(clone, 'origin/main') === pushed, '已推送的提交可以作为新指针')

    writeFileSync(join(clone, 'a.txt'), '2\n')
    git(clone, 'commit', '--quiet', '-am', 'local only')
    const local = git(clone, 'rev-parse', 'HEAD')
    ok(throwsWith(() => resolvePushedCommit(clone, local), /还没推到 fork 远端/), '只在本地的提交被拒绝，提示先推送')
    ok(throwsWith(() => resolvePushedCommit(clone, 'no-such-ref'), /找不到/), '不存在的提交给出说明')

    git(clone, 'push', '--quiet', 'origin', 'HEAD:main')
    ok(resolvePushedCommit(clone, local) === local, '推送后同一提交可以升级')

    ok(resolvePushedCommit(seed, 'main') === local, '显式分支解析到远端最新提交，而不是落后的同名本地分支')
    ok(resolvePushedCommit(seed, pushed) === pushed, '仍允许精确固定远端历史中的旧提交')
    assertCleanCheckout(clone)
    writeFileSync(join(clone, 'a.txt'), '3\n')
    ok(throwsWith(() => assertCleanCheckout(clone), /未提交的改动/), '子模块里有未提交改动时不升级')
  })
})
