import { initGitRepo, runSuite } from './lib/test-suite.mjs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

await runSuite(import.meta.url, async (ok, _compile, { tempDir, compileInline, withEnv }) => {
  const root = await tempDir('inkstone-move-subagents-')
  const home = join(root, 'home'), appdata = join(root, 'appdata')
  const from = join(home, '.inkstone'), to = join(root, 'moved', 'data')
  const project = join(root, 'project')
  const id = 'sub-fixture-1'
  const archive = join(from, 'yan', 'subagents')
  const patch = join(archive, `${id}.patch`), outputs = join(archive, `${id}-outputs`)
  await initGitRepo(project, { 'a.txt': 'old\n' })
  await mkdir(outputs, { recursive: true })
  await mkdir(join(appdata, 'yan-desktop'), { recursive: true })
  await writeFile(join(from, 'yan', 'desktop.json'), '{}')
  await writeFile(patch, 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new\n')
  // 子代理自己产出的文件，内容里恰好有旧路径也不归搬家管
  const product = JSON.stringify({ path: patch })
  await writeFile(join(outputs, 'product.json'), product)
  await writeFile(join(archive, `${id}.json`), JSON.stringify({
    id, task: '改一下', rootCwd: project, cwd: project, status: 'done', startedAt: 1, endedAt: 2, isolation: 'worktree', review: 'pending',
    transcript: [], diff: { files: 1, additions: 1, deletions: 1, paths: ['a.txt'], patchPath: patch }, patchPath: patch, resultPath: patch, savedOutputsPath: outputs
  }))
  await writeFile(join(appdata, 'yan-desktop', 'storage-move.json'), JSON.stringify({ target: to }))

  const clean = Object.fromEntries(['PORTABLE_EXECUTABLE_DIR', 'PORTABLE_EXECUTABLE_FILE', 'YAN_PI_DIR', 'YAN_DATA_DIR', 'YAN_SESSIONS_DIR', 'YAN_USER_DATA'].map((key) => [key, undefined]))
  await withEnv({ ...clean, HOME: home, USERPROFILE: home, APPDATA: appdata }, async () => {
    const M = await compileInline(`
      export { runPendingStorageMove } from './src/main/storage-move'
      export { SubagentHistory } from './src/main/subagent-history'
      export { applyPatch } from './src/main/subagent-isolation'
    `, { electron: true })
    const moved = await M.runPendingStorageMove()
    ok(moved.ok && moved.leftover !== from, '数据目录搬完，旧目录改名留底', JSON.stringify(moved))
    const history = new M.SubagentHistory(join(to, 'yan', 'subagents'))
    await history.load()
    const run = history.get(id)?.run
    const merged = await M.applyPatch(project, run.diff.patchPath)
    ok(merged.ok && await readFile(join(project, 'a.txt'), 'utf8') === 'new\n', '搬家后仍能合并子代理还没处理的改动', JSON.stringify(merged))
    ok(run.savedOutputsPath === join(to, 'yan', 'subagents', `${id}-outputs`) && run.resultPath === run.diff.patchPath, '另存的产物也指向新位置', JSON.stringify(run))
    ok(await readFile(join(run.savedOutputsPath, 'product.json'), 'utf8') === product, '另存的产物内容一字不改')
  })
})
