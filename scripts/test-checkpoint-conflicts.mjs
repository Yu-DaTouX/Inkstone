import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withTestDir } from './lib/test-env.mjs'
import { importTestBundle } from './lib/test-bundle.mjs'

await withTestDir('inkstone-checkpoint-conflicts-', async (root) => {
  process.env.YAN_DATA_DIR = join(root, 'profile')
  process.env.GIT_CONFIG_NOSYSTEM = '1'
  process.env.GIT_CONFIG_GLOBAL = join(root, 'no-global')
  const cp = await importTestBundle({ entryPoints: ['src/main/checkpoints.ts'] })
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^GIT_/i.test(key) || /^GIT_CONFIG_(GLOBAL|NOSYSTEM)$/.test(key)))
  async function repository(name) {
    const cwd = join(root, name)
    await mkdir(cwd)
    execFileSync('git', ['init', '-q'], { cwd, windowsHide: true, env })
    return cwd
  }
  const bytes = Buffer.from([0, 255, 128, 13, 10])
  for (const scenario of ['exact', 'ancestor', 'descendant', 'mixed', 'sibling', 'file-to-dir', 'dir-to-file']) {
    const cwd = await repository(scenario)
    const config = join(cwd, '配置 local')
    const nested = ['ancestor', 'sibling', 'file-to-dir'].includes(scenario)
    const wanted = nested ? join(config, 'wanted') : config
    if (nested) await mkdir(config)
    if (scenario === 'sibling') await writeFile(join(cwd, '.gitignore'), 'private\n')
    await writeFile(wanted, 'checkpoint')
    await writeFile(join(cwd, 'other'), 'before')
    const first = await cp.captureCheckpoint(cwd, 's', 'initial')
    await unlink(wanted)
    if (nested) await rmdir(config)
    await writeFile(join(cwd, 'other'), 'after')
    const captured = scenario === 'file-to-dir' || scenario === 'dir-to-file'
    await writeFile(join(cwd, '.gitignore'), captured ? 'unrelated\n' : scenario === 'mixed' ? 'private\n' : '配置 local\n')
    assert.ok(await cp.captureCheckpoint(cwd, 's', 'remove original from shadow index'))
    const inDir = ['descendant', 'mixed', 'sibling', 'dir-to-file'].includes(scenario)
    const local = inDir ? join(config, 'private') : config
    if (inDir) await mkdir(config)
    if (scenario === 'mixed') await writeFile(join(config, 'saved'), 'in snapshot')
    if (scenario === 'exact') assert.ok((await cp.previewCheckpoint(cwd, first.id)).ok)
    await writeFile(local, bytes)
    const preview = await cp.previewCheckpoint(cwd, first.id)
    const result = await cp.restoreCheckpoint(cwd, first.id, 's')
    if (captured || scenario === 'sibling') {
      assert.ok(preview.ok && result.ok, JSON.stringify({ preview, result }))
      assert.equal(await readFile(wanted, 'utf8'), 'checkpoint')
      if (!captured) assert.deepEqual(await readFile(local), bytes)
      assert.ok((await cp.restoreCheckpoint(cwd, result.undoId, 's')).ok)
    } else {
      assert.equal(preview.ok, false)
      assert.match(preview.error, /配置 local/)
      assert.equal(result.ok, false)
      assert.equal(result.mayHaveChanged, undefined)
      assert.equal(result.error, preview.error)
      assert.equal(result.restored, 0)
    }
    assert.equal(await readFile(join(cwd, 'other'), 'utf8'), 'after')
    assert.deepEqual(await readFile(local), bytes)
    console.log('✓', scenario)
  }

  for (const git of [true, false]) {
    const cwd = git ? await repository('hidden-git') : join(root, 'hidden-plain')
    await mkdir(join(cwd, 'local'), { recursive: true })
    const rules = join(cwd, '.gitignore')
    const local = join(cwd, 'local', 'private')
    await writeFile(rules, 'local/\n')
    await writeFile(local, bytes)
    const hidden = await cp.captureCheckpoint(cwd, 's', 'ignored at baseline')
    await unlink(rules)
    assert.equal((await cp.previewCheckpoint(cwd, hidden.id)).ok, false)
    assert.equal((await cp.restoreCheckpoint(cwd, hidden.id, 's')).ok, false)
    assert.deepEqual(await readFile(local), bytes, 'unignoring a file does not make it new')
  }

  const cwd = await repository('undo')
  const local = join(cwd, 'config')
  await writeFile(join(cwd, '.gitignore'), 'config\n')
  const original = await cp.captureCheckpoint(cwd, 's', 'before new file')
  await unlink(join(cwd, '.gitignore'))
  await writeFile(local, 'snapshot')
  const rollback = await cp.restoreCheckpoint(cwd, original.id, 's')
  assert.ok(rollback.ok && rollback.undoId)
  assert.ok((await cp.previewCheckpoint(cwd, rollback.undoId)).ok)
  await writeFile(local, bytes)
  const undo = await cp.restoreCheckpoint(cwd, rollback.undoId, 's')
  assert.equal(undo.ok, false, 'a file created after preview must still block undo')
  assert.equal(undo.mayHaveChanged, undefined)
  assert.deepEqual(await readFile(local), bytes)
  assert.equal(await readFile(join(cwd, '.gitignore'), 'utf8'), 'config\n')
  console.log('✓ undo rechecks ignored conflicts after preview')

  const failing = await importTestBundle({
    entryPoints: ['src/main/checkpoints.ts'],
    plugins: [{ name: 'fail-worktree-update', setup(builder) {
      builder.onResolve({ filter: /^\.\/git-service$/ }, () => ({ path: 'git', namespace: 'fail-update' }))
      builder.onLoad({ filter: /.*/, namespace: 'fail-update' }, () => ({
        contents: `
          import { gitRun as run } from './src/main/git-service.ts'
          export const gitRun = async (cwd, args, opts) => args.includes('read-tree') && args.includes('-u')
            ? { ok: false, stdout: '', stderr: 'busy file', error: 'busy file' }
            : run(cwd, args, opts)
        `, loader: 'js', resolveDir: process.cwd()
      }))
    } }]
  })
  const busy = await repository('busy')
  await writeFile(join(busy, 'file'), 'old')
  const checkpoint = await cp.captureCheckpoint(busy, 's', 'initial')
  await writeFile(join(busy, 'file'), 'current')
  const failed = await failing.restoreCheckpoint(busy, checkpoint.id, 's')
  assert.equal(failed.ok, false)
  assert.equal(failed.mayHaveChanged, true)
  assert.ok(failed.undoId)
  assert.match(failed.error, /busy file/)
  assert.ok((await cp.restoreCheckpoint(busy, failed.undoId, 's')).ok)
  assert.equal(await readFile(join(busy, 'file'), 'utf8'), 'current')
  console.log('✓ only the worktree update failure signals possible partial changes and offers a usable undo')
})
