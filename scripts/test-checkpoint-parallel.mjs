import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withTestDir } from './lib/test-env.mjs'
import { importTestBundle } from './lib/test-bundle.mjs'

await withTestDir('inkstone-checkpoint-pair-', async (root) => {
  process.env.YAN_DATA_DIR = join(root, 'profile')
  process.env.GIT_CONFIG_NOSYSTEM = '1'
  process.env.GIT_CONFIG_GLOBAL = join(root, 'no-global')
  const cp = await importTestBundle({ entryPoints: ['src/main/checkpoints.ts'] })
  const cwd = join(root, '目录 with spaces')
  const other = join(root, 'other')
  await Promise.all([mkdir(cwd), mkdir(other)])
  const text = (file) => readFile(join(cwd, file), 'utf8')
  const put = (file, contents) => writeFile(join(cwd, file), contents)
  const git = (...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid',
    '-c', 'core.hooksPath=' + join(root, 'no-hooks'), ...args], {
    cwd, windowsHide: true, encoding: 'utf8',
    env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k) || /^GIT_CONFIG_(GLOBAL|NOSYSTEM)$/.test(k)))
  })
  git('init', '-q')
  await put('tracked', 'original\n')
  await put('.gitignore', 'ignored\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'isolated fixture')
  await put('tracked', 'staged\n')
  git('add', 'tracked')
  await put('tracked', 'dirty\r\n')
  await put('untracked', 'not in user index\n')
  await put('ignored', 'keep outside checkpoint')
  const userState = async () => ({
    index: await readFile(join(cwd, '.git', 'index')),
    head: git('rev-parse', 'HEAD'),
    refs: git('show-ref')
  })
  const before = await userState()
  const [first, same, separate] = await Promise.all([
    cp.captureCheckpoint(cwd, 'one', 'before'),
    cp.captureCheckpoint(cwd, 'two', 'same workspace'),
    cp.captureCheckpoint(other, 'one', 'other workspace')
  ])
  assert.ok(first && same && separate)
  assert.notEqual(first.id, same.id)
  const dir = join(process.env.YAN_DATA_DIR, 'checkpoints')
  const indexes = await Promise.all((await readdir(dir)).map(async (entry) => JSON.parse(await readFile(join(dir, entry, 'index.json'), 'utf8'))))
  const records = indexes.find((index) => index.cwd === cwd).records
  assert.equal(records.length, 2)
  assert.equal(records[0].sha, records[1].sha)
  assert.equal((await cp.listCheckpoints(other, 'one'))[0].id, separate.id)
  assert.equal((await cp.listCheckpoints(cwd, 'two'))[0].id, same.id)
  assert.equal((await cp.restoreCheckpoint(other, first.id, 'one')).ok, false)

  await put('tracked', 'external edit\n')
  await unlink(join(cwd, 'untracked'))
  await put('new', 'new after snapshot\n')
  await put('ignored', 'new ignored bytes')
  const changed = await cp.captureCheckpoint(cwd, 'two', 'external')
  assert.ok(changed)
  const restored = await cp.restoreCheckpoint(cwd, first.id, 'one')
  assert.ok(restored.ok && restored.undoId)
  assert.equal(await text('tracked'), 'dirty\r\n')
  assert.equal(await text('untracked'), 'not in user index\n')
  await assert.rejects(text('new'), { code: 'ENOENT' })
  assert.equal(await text('ignored'), 'new ignored bytes')
  assert.deepEqual(await userState(), before)
  const undo = await cp.restoreCheckpoint(cwd, restored.undoId, 'one')
  assert.ok(undo.ok)
  assert.equal(await text('tracked'), 'external edit\n')
  assert.equal(await text('new'), 'new after snapshot\n')
  await assert.rejects(text('untracked'), { code: 'ENOENT' })
  assert.deepEqual(await userState(), before)
  console.log('✓ dirty + staged, untracked, deleted, ignored, concurrent sessions, undo, user refs and index')

  const isolated = await importTestBundle({
    entryPoints: ['src/main/checkpoints.ts'],
    plugins: [{ name: 'parallel-checkpoint', setup(builder) {
      builder.onResolve({ filter: /^\.\/git-service$/ }, () => ({ path: 'git', namespace: 'stub' }))
      builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
        contents: 'export const gitRun = (...args) => globalThis.__captureGit(...args)', loader: 'js'
      }))
    } }]
  })
  try {
    for (const failure of ['count', 'tree', 'throw', 'over-limit']) {
      const project = join(root, 'fail-' + failure)
      await mkdir(project)
      const gate = Promise.withResolvers()
      const entered = Promise.withResolvers()
      const calls = []
      let deadline
      globalThis.__captureGit = async (_cwd, args, opts) => {
        calls.push(args)
        deadline ??= opts.deadline
        assert.equal(deadline, opts.deadline)
        const ok = { ok: true, stdout: '', stderr: '' }
        if (args.includes('ls-files') && !args.includes('--others')) {
          if (failure === 'tree') { await gate.promise; return ok }
          if (failure === 'throw') throw Error('count rejected')
          if (failure === 'over-limit') return { ...ok, stdout: 'a\0'.repeat(30_001) }
          return { ...ok, ok: false }
        }
        if (args.includes('write-tree')) {
          entered.resolve()
          if (failure === 'tree') return { ...ok, ok: false }
          await gate.promise
          return { ...ok, stdout: 'a'.repeat(40) }
        }
        return ok
      }
      let done = false
      const pending = isolated.captureCheckpoint(project, 'first', 'in flight').finally(() => { done = true })
      await Promise.race([entered.promise, pending.then(() => { throw Error('write-tree never started') })])
      const started = calls.length
      assert.equal(await isolated.captureCheckpoint(project, 'second', 'queued', 5), null)
      assert.equal(calls.length, started)
      assert.equal(done, false)
      gate.resolve()
      assert.equal(await pending, null)
      assert.equal(calls.some((args) => args.includes('commit-tree') || args.includes('update-ref')), false)
      assert.deepEqual(await isolated.listCheckpoints(project, 'first'), [])
    }
  } finally {
    delete globalThis.__captureGit
  }
  console.log('✓ both readers settle before unlocking; no publication on count/tree failure, rejection or overflow')
})
