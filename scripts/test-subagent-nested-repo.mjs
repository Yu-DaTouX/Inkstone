import './lib/test-isolate.mjs'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createKeepRepo, pollFor, recordingRpcFactory } from './lib/subagent-test-fixtures.mjs'
import { runSuite } from './lib/test-suite.mjs'

const DAY = 24 * 60 * 60 * 1000
const git = (cwd, ...args) => execFileSync('git', ['-c', 'protocol.file.allow=always', '-c', 'user.email=a@b.c', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })

await runSuite(import.meta.url, async (ok, compile, { tempDir }) => {
  const { SubagentController } = await compile('src/main/subagents.ts')
  const base = await tempDir('inkstone-nested-repo-')
  const lib = await createKeepRepo(base, 'lib', 'notes/\n')
  const controller = (cwd, archive) => {
    const factory = recordingRpcFactory()
    const ctrl = new SubagentController({ cwd, archiveDir: archive, createRpc: factory.createRpc, onChange: () => {}, onFinished: () => {} })
    ctrl.waitTranscriptQuiet = async () => {}
    return { ctrl, factory }
  }
  const start = async (name, { submodule = false } = {}) => {
    const repo = await createKeepRepo(base, name, 'reports/\n')
    if (submodule) {
      git(repo, 'submodule', '-q', 'add', lib, 'lib')
      git(repo, 'commit', '-qm', 'sub')
    }
    const archive = join(base, `${name}-archive`)
    const { ctrl, factory } = controller(repo, archive)
    const started = await ctrl.start('改东西', undefined, 'worktree', undefined, undefined, { cwd: repo, parentSessionId: 'p' })
    ok(started.ok, `${name}：worktree 子代理启动`, started.error ?? '')
    const { id, cwd: tree } = started.run
    if (submodule) git(tree, 'submodule', '-q', 'update', '--init')
    const finish = async () => {
      factory.created.at(-1).emit('event', { type: 'agent_settled' })
      ok(await pollFor(() => ctrl.get(id)?.status === 'done' && ctrl.runs.get(id)?.reviewDecided, 10000), `${name}：子代理正常结束`)
      return ctrl.get(id)
    }
    return { repo, archive, ctrl, id, tree, finish, saved: join(archive, `${id}-outputs`) }
  }
  const read = (path) => readFile(path, 'utf8').catch(() => '')

  {
    // 脚手架、git clone 都会在工作树里留下自己的仓库
    const { repo, ctrl, id, tree, finish, saved } = await start('内嵌仓库')
    await mkdir(join(tree, 'app'), { recursive: true })
    await writeFile(join(tree, 'app', 'main.js'), 'only copy\n')
    git(join(tree, 'app'), 'init', '-q')
    git(join(tree, 'app'), 'add', '.')
    git(join(tree, 'app'), 'commit', '-qm', 'scaffold')
    await finish()
    const merged = await ctrl.merge(id)
    ok(merged.ok && (await read(join(saved, 'app', 'main.js')) || await read(join(repo, 'app', 'main.js'))) === 'only copy\n', '合并后内嵌仓库里的文件没丢', JSON.stringify(merged))
    ok(/内嵌仓库/.test(merged.warning ?? '') && merged.warning.includes(saved), '合并回执说清哪些没进项目、另存在哪', merged.warning)
  }

  {
    const { ctrl, id, tree, finish, saved } = await start('子模块未提交', { submodule: true })
    await writeFile(join(tree, 'lib', 'a.txt'), 'edited in submodule\n')
    await writeFile(join(tree, 'lib', 'b.txt'), 'new in submodule\n')
    const run = await finish()
    ok(run.review === 'pending' && await read(join(tree, 'lib', 'a.txt')) === 'edited in submodule\n', '只改了子模块里的文件：不当成「没改动」，工作树留着待处置', JSON.stringify({ review: run.review, error: run.error }))
    const discarded = await ctrl.discard(id)
    ok(discarded.ok && await read(join(saved, 'lib', 'a.txt')) === 'edited in submodule\n' && await read(join(saved, 'lib', 'b.txt')) === 'new in submodule\n', '清理工作树前先另存子模块里改过的文件', JSON.stringify(discarded))
  }

  {
    const { repo, archive, ctrl, id, tree, finish, saved } = await start('子模块已提交', { submodule: true })
    await writeFile(join(tree, 'lib', 'a.txt'), 'committed in submodule\n')
    git(join(tree, 'lib'), 'commit', '-qam', 'local only')
    await writeFile(join(tree, 'a.txt'), 'outer change\n')
    await finish()
    await ctrl.stopAll()
    const reopened = controller(repo, archive).ctrl
    await reopened.loadHistory()
    await new Promise((resolve) => setTimeout(resolve, 100))
    const merged = await reopened.merge(id)
    ok(merged.ok && !existsSync(tree) && await read(join(repo, 'a.txt')) === 'outer change\n', '重启后合并：外层改动照常进项目', JSON.stringify(merged))
    ok(await read(join(saved, 'lib', 'a.txt')) === 'committed in submodule\n' && /子模块/.test(merged.warning ?? ''), '只在本地提交过的子模块改动另存并说明', merged.warning)
  }

  {
    const { repo, archive, ctrl, id, tree, finish, saved } = await start('闲置清理', { submodule: true })
    await writeFile(join(tree, 'a.txt'), 'outer change\n')
    await writeFile(join(tree, 'lib', 'a.txt'), 'idle submodule edit\n')
    await finish()
    await ctrl.stopAll()
    const reopened = controller(repo, archive).ctrl
    await reopened.loadHistory()
    await new Promise((resolve) => setTimeout(resolve, 100))
    const retired = await reopened.pruneIdleWorktrees({ now: Date.now() + 8 * DAY })
    ok(retired.includes(id) && !existsSync(tree) && await read(join(saved, 'lib', 'a.txt')) === 'idle submodule edit\n', '闲置超期自动清理前也另存', JSON.stringify(retired))
  }

  {
    const { tree, finish } = await start('子模块没改', { submodule: true })
    const run = await finish()
    ok(run.review === 'none' && !existsSync(tree), '只是拉取了子模块、什么都没改：照旧直接清理', JSON.stringify({ review: run.review, error: run.error }))
  }
})
