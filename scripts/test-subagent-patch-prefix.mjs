import './lib/test-isolate.mjs'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createKeepRepo, pollFor, recordingRpcFactory } from './lib/subagent-test-fixtures.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile, { tempDir }) => {
  const { SubagentController } = await compile('src/main/subagents.ts')
  const base = await tempDir('inkstone-patch-prefix-')
  const repo = await createKeepRepo(base, 'repo', '')
  // 不少人在全局 Git 配置里关掉 a/ b/ 前缀，方便从差异里直接复制路径
  execFileSync('git', ['config', 'diff.noprefix', 'true'], { cwd: repo })
  const factory = recordingRpcFactory()
  const ctrl = new SubagentController({ cwd: repo, archiveDir: join(base, 'archive'), createRpc: factory.createRpc, onChange: () => {}, onFinished: () => {} })
  ctrl.waitTranscriptQuiet = async () => {}
  const started = await ctrl.start('新建文件', undefined, 'worktree', undefined, undefined, { cwd: repo, parentSessionId: 'p' })
  const { id, cwd: tree } = started.run
  await mkdir(join(tree, 'src'))
  await writeFile(join(tree, 'src', 'new.txt'), 'new\n')
  factory.created.at(-1).emit('event', { type: 'agent_settled' })
  ok(await pollFor(() => ctrl.get(id)?.review === 'pending', 10000), '子代理结束，改动待合并')
  const merged = await ctrl.merge(id)
  ok(merged.ok && existsSync(join(repo, 'src', 'new.txt')) && !existsSync(join(repo, 'new.txt')), '关掉差异前缀时，合并仍把文件放到原来的目录', JSON.stringify({ merged, misplaced: existsSync(join(repo, 'new.txt')) }))
})
