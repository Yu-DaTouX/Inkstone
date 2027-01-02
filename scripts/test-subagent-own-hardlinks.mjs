import './lib/test-isolate.mjs'
import { existsSync } from 'node:fs'
import { link, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createKeepRepo, pollFor, recordingRpcFactory } from './lib/subagent-test-fixtures.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile, { tempDir }) => {
  const { SubagentController } = await compile('src/main/subagents.ts')
  const base = await tempDir('inkstone-own-hardlinks-')
  const finish = async (name, work) => {
    const repo = await createKeepRepo(base, name, '')
    const factory = recordingRpcFactory()
    const ctrl = new SubagentController({ cwd: repo, archiveDir: join(base, `${name}-archive`), createRpc: factory.createRpc, onChange: () => {}, onFinished: () => {} })
    ctrl.waitTranscriptQuiet = async () => {}
    const { run } = await ctrl.start('写报告', undefined, 'worktree', undefined, undefined, { cwd: repo, parentSessionId: 'p' })
    await work(run.cwd)
    factory.created[0].emit('event', { type: 'agent_settled' })
    await pollFor(() => ctrl.runs.get(run.id)?.reviewDecided, 5000)
    return { repo, ctrl, run: ctrl.get(run.id), tree: run.cwd }
  }

  const own = await finish('own', async (tree) => {
    await writeFile(join(tree, 'report.md'), '唯一一份')
    await mkdir(join(tree, 'latest'))
    await link(join(tree, 'report.md'), join(tree, 'latest', 'report.md'))
  })
  ok(own.run.review === 'pending' && own.run.diff?.files === 2, '子代理自己建的硬链接文件进补丁，不随工作树删掉', JSON.stringify({ review: own.run.review, diff: own.run.diff }))
  const merged = await own.ctrl.merge(own.run.id)
  ok(merged.ok && await readFile(join(own.repo, 'report.md'), 'utf8').catch(() => '') === '唯一一份' && await readFile(join(own.repo, 'latest/report.md'), 'utf8').catch(() => '') === '唯一一份', '合并后两个名字都在', JSON.stringify(merged))

  const secret = join(base, 'outside.txt')
  await writeFile(secret, '外面的文件')
  const outside = await finish('outside', async (tree) => {
    await link(secret, join(tree, 'stolen.txt'))
    await writeFile(join(tree, 'real.txt'), '正常改动')
  })
  ok(outside.run.diff?.files === 1 && outside.run.diff.skippedLinks?.includes('stolen.txt'), '从外面连进来的硬链接照旧不进补丁', JSON.stringify(outside.run.diff))
  ok(existsSync(secret), '外面的文件没动')
})
