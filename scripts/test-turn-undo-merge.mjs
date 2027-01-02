import './lib/test-isolate.mjs'
import { pollFor, createKeepRepo, recordingRpcFactory } from './lib/subagent-test-fixtures.mjs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runSuite, sleep } from './lib/test-suite.mjs'

// 一个会话在跑的时候，别的会话把子代理的改动合进同一个项目：撤销这一轮不能把合进来的退掉
await runSuite(import.meta.url, async (ok, _compile, { tempDir, compileInline }) => {
  const api = await compileInline(['checkpoints', 'turn-undo', 'workspace-activity', 'subagents'].map((name) => `export * from './src/main/${name}'`).join('\n'), { packages: 'external' })
  const base = await tempDir('inkstone-undo-merge-')
  const repo = await createKeepRepo(base, 'repo', 'out/\n')
  const factory = recordingRpcFactory()
  const ctrl = new api.SubagentController({ cwd: repo, archiveDir: join(base, 'archive'), createRpc: factory.createRpc, onChange: () => {}, onFinished: () => {} })
  ctrl.waitTranscriptQuiet = async () => {}
  try {
    const started = await ctrl.start('改 a', undefined, 'worktree', undefined, undefined, { cwd: repo, parentSessionId: 'other' })
    ok(started.ok, '别的会话派出子代理')
    await writeFile(join(started.run.cwd, 'a.txt'), '子代理改的\n')
    factory.created.at(-1).emit('event', { type: 'agent_settled' })
    await pollFor(() => ctrl.get(started.run.id)?.review === 'pending', 8000)

    const record = await api.captureCheckpoint(repo, 'mine', '跑个命令', 60_000)
    await sleep(5)
    const work = api.beginWork('mine', repo)
    work.noteCommand()
    await writeFile(join(repo, 'b.txt'), '命令写的\n')
    ok((await ctrl.merge(started.run.id)).ok, '这期间用户合并了子代理的改动')
    work.end('mine')
    await sleep(5)
    ok(await api.noteTurnEnd(repo, 'mine', 60_000), '这一轮停下')
    const seen = await api.previewTurnUndo(repo, record.id, 'mine', { files: [] })
    ok(seen.ok && !seen.changes.some((change) => change.path === 'a.txt'), '合进来的文件不算这一轮的', JSON.stringify(seen))
    await api.undoTurn(repo, record.id, 'mine', { files: [] })
    ok(await readFile(join(repo, 'a.txt'), 'utf8') === '子代理改的\n', '撤销以后还在')
  } finally {
    await ctrl.stopAll?.()
  }
})
