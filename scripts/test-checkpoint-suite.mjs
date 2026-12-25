import { runSuite, sleep, initGitRepo } from './lib/test-suite.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { access, link, mkdir, readFile, readdir, rename, rm, rmdir, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

await runSuite(import.meta.url, async (ok, compile, { tempDir, withEnv }) => {
  const dataRoot = process.env.YAN_DATA_DIR
  const cp = await compile('src/main/checkpoints.ts')
  const git = (args) => execFileSync('git', args, { encoding: 'utf8', windowsHide: true })
  const exists = (p) => access(p).then(() => true, () => false)

  async function projectDirOf(dataDir, cwd) {
    for (const name of await readdir(join(dataDir, 'checkpoints')).catch(() => [])) {
      const dir = join(dataDir, 'checkpoints', name)
      const index = JSON.parse(await readFile(join(dir, 'index.json'), 'utf8').catch(() => 'null') ?? 'null')
      if (index?.cwd && index.cwd.replace(/\\/g, '/').toLowerCase() === cwd.replace(/\\/g, '/').toLowerCase()) return dir
    }
    return null
  }

  // 1. Big changes: wipe project (incl .git), delete folder, mass renames, oversized files
  {
    const FILES = 400
    const walk = async (dir, base = dir, acc = new Map()) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const p = join(dir, entry.name)
        const rel = p.slice(base.length + 1).replace(/\\/g, '/')
        if (rel === '.git' || rel.startsWith('.git/')) continue
        if (entry.isDirectory()) await walk(p, base, acc)
        else acc.set(rel, createHash('sha1').update(await readFile(p)).digest('hex'))
      }
      return acc
    }
    const differs = (a, b) => [...a.keys(), ...b.keys()].filter((k) => a.get(k) !== b.get(k))
    const makeProject = async () => {
      const files = {}
      for (let i = 0; i < FILES; i++) files[`src/m${i % 20}/f${i}.ts`] = `export const v${i} = ${i}\n`
      const { dir } = await initGitRepo(await tempDir('yan-cp-big-proj-'), files)
      return dir
    }
    const d1 = await makeProject()
    const b1 = await walk(d1)
    const r1 = await cp.captureCheckpoint(d1, 's', '删库', 60_000)
    for (const name of await readdir(d1)) await rm(join(d1, name), { recursive: true, force: true })
    const p1 = await cp.previewCheckpoint(d1, r1.id)
    ok(p1.ok && p1.total === FILES && p1.gitDirLost === true, '删光项目预览列出全部文件并提示 .git 找不回')
    ok((await cp.restoreCheckpoint(d1, r1.id, 's')).ok && differs(b1, await walk(d1)).length === 0, '删光项目文件全部恢复')

    const d2 = await makeProject()
    const b2 = await walk(d2)
    const r2 = await cp.captureCheckpoint(d2, 's', '删文件夹', 60_000)
    await rm(d2, { recursive: true, force: true })
    const p2 = await cp.previewCheckpoint(d2, r2.id)
    ok((await cp.listCheckpoints(d2, 's')).length === 1 && p2.ok && p2.folderMissing === true && p2.total === FILES, '删文件夹后撤回入口与预览正确')
    const done2 = await cp.restoreCheckpoint(d2, r2.id, 's')
    ok(done2.ok && differs(b2, await walk(d2)).length === 0 && (await cp.restoreCheckpoint(d2, done2.undoId, 's')).ok && (await walk(d2)).size === 0, '删文件夹恢复与撤销回到空文件夹')

    const d3 = await makeProject()
    const b3 = await walk(d3)
    const r3 = await cp.captureCheckpoint(d3, 's', '改名', 60_000)
    await mkdir(join(d3, 'moved'))
    for (let i = 0; i < FILES; i++) await rename(join(d3, 'src', `m${i % 20}`, `f${i}.ts`), join(d3, 'moved', `g${i}.js`))
    const done3 = await cp.restoreCheckpoint(d3, r3.id, 's')
    ok(done3.ok && done3.restored === FILES * 2 && differs(b3, await walk(d3)).length === 0, '大量改名恢复原名原位置')

    const d4 = await makeProject()
    await writeFile(join(d4, 'data.db'), Buffer.alloc(21 * 1024 * 1024, 1))
    const r4 = await cp.captureCheckpoint(d4, 's', '大文件', 60_000)
    await rm(join(d4, 'data.db'))
    const p4 = await cp.previewCheckpoint(d4, r4.id)
    ok(p4.ok && JSON.stringify(p4.unsavedLost) === '["data.db"]', '超过上限的大文件被删时预览说明找不回')
  }

  // 2. Raw bytes preservation (.gitattributes) & stale index.lock recovery & corrupt index fallback
  {
    const proj = await tempDir('yan-cp-bytes-proj-')
    const marker = join(proj, 'filter-ran.txt')
    await writeFile(join(proj, '.gitattributes'), '* text eol=lf\n*.dat filter=upper\n')
    await writeFile(join(proj, 'a.txt'), 'line1\r\nline2\r\n')
    await writeFile(join(proj, 'data.dat'), 'hello world\r\n')
    const first = await cp.captureCheckpoint(proj, 'sess-bytes', '原始字节')
    const pDir = await projectDirOf(dataRoot, proj)
    const repo = join(pDir, 'repo.git')
    ok(!!first && /-text/.test(await readFile(join(repo, 'info', 'attributes'), 'utf8')), '影子仓库写入 -text 属性覆盖')
    git(['--git-dir', repo, 'config', 'filter.upper.clean', `sh -c 'echo ran >> ${marker.replace(/\\/g, '/')}; tr a-z A-Z'`])
    await writeFile(join(proj, 'a.txt'), 'changed\n')
    await writeFile(join(proj, 'data.dat'), 'changed again\n')
    ok(!!(await cp.captureCheckpoint(proj, 'sess-bytes', '改过之后')) && !existsSync(marker), '抓快照不执行项目 .gitattributes 过滤器')
    const restored = await cp.restoreCheckpoint(proj, first.id, 'sess-bytes')
    ok(restored.ok && (await readFile(join(proj, 'a.txt'))).equals(Buffer.from('line1\r\nline2\r\n')) && (await readFile(join(proj, 'data.dat'))).equals(Buffer.from('hello world\r\n')) && !existsSync(marker), '恢复保留原始 CRLF 与字节且不触发过滤器')

    const lock = join(repo, 'index.lock')
    const aged = (m = 5) => { const d = new Date(Date.now() - m * 60_000); return utimes(lock, d, d) }
    await writeFile(lock, 'lock'); await aged()
    ok((await cp.captureCheckpoint(proj, 'sess-bytes', '被锁住')) === null && existsSync(lock), '无本进程退出证据不删锁')
    cp.noteCheckpointGitKilled(proj, Date.now())
    ok(!!(await cp.captureCheckpoint(proj, 'sess-bytes', '回收遗锁')) && !existsSync(lock), '有退出证据时回收遗锁')
    cp.noteCheckpointGitKilled(proj, Date.now() - 60_000)
    await writeFile(lock, 'lock')
    ok((await cp.captureCheckpoint(proj, 'sess-bytes', '新锁')) === null && existsSync(lock), '证据之后的新锁保留')
    await rm(lock, { force: true })
    cp.noteCheckpointGitKilled(proj, Date.now())
    await writeFile(lock, 'lock'); await aged()
    assert.ok(await cp.captureCheckpoint(proj, 'sess-bytes', '第一次'))
    await writeFile(lock, 'lock2'); await aged()
    ok((await cp.captureCheckpoint(proj, 'sess-bytes', '第二次')) === null && existsSync(lock), '退出证据只用一次')
    await rm(lock, { force: true })
    await writeFile(lock, 'lock'); await aged(15)
    ok(!!(await cp.captureCheckpoint(proj, 'sess-bytes', '旧锁')) && !existsSync(lock), '超 10 分钟的锁正常回收')
    const list = await cp.listCheckpoints(proj, 'sess-bytes')
    ok((await cp.previewCheckpoint(proj, list[0].id)).ok, '遗锁回收后预览正常')

    await writeFile(join(pDir, 'index.json'), '{not json')
    assert.deepEqual(await cp.listCheckpoints(proj, 'sess-bytes'), [])
    assert.ok(await cp.captureCheckpoint(proj, 'sess-bytes', '修好索引'))
    await cp.captureCheckpoint(proj, 'sess-bytes', '再存一次')
    const backups = (await readdir(pDir)).filter((n) => n.includes('.corrupt-'))
    ok(backups.length === 1, '坏索引降级为空、重建并只备份一次')
  }

  // 3. Conflicts & ignored-file protection & partial worktree failure undo
  {
    const root = await tempDir('inkstone-checkpoint-conflicts-')
    const bytes = Buffer.from([0, 255, 128, 13, 10])
    await withEnv({ GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'no-global') }, async () => {
      const makeRepo = async (name) => (await initGitRepo(join(root, name), {}, { commit: false })).dir
      for (const scenario of ['exact', 'ancestor', 'descendant', 'mixed', 'sibling', 'file-to-dir', 'dir-to-file']) {
        const cwd = await makeRepo(scenario)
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
        assert.ok(await cp.captureCheckpoint(cwd, 's', 'remove original'))
        const inDir = ['descendant', 'mixed', 'sibling', 'dir-to-file'].includes(scenario)
        const local = inDir ? join(config, 'private') : config
        if (inDir) await mkdir(config)
        if (scenario === 'mixed') await writeFile(join(config, 'saved'), 'in snapshot')
        if (scenario === 'exact') assert.ok((await cp.previewCheckpoint(cwd, first.id)).ok)
        await writeFile(local, bytes)
        const preview = await cp.previewCheckpoint(cwd, first.id)
        const result = await cp.restoreCheckpoint(cwd, first.id, 's')
        if (captured || scenario === 'sibling') {
          assert.ok(preview.ok && result.ok && (await readFile(wanted, 'utf8')) === 'checkpoint')
          if (!captured) assert.deepEqual(await readFile(local), bytes)
          assert.ok((await cp.restoreCheckpoint(cwd, result.undoId, 's')).ok)
        } else {
          assert.equal(preview.ok, false); assert.match(preview.error, /配置 local/)
          assert.equal(result.ok, false); assert.equal(result.mayHaveChanged, undefined); assert.equal(result.error, preview.error); assert.equal(result.restored, 0)
        }
        assert.equal(await readFile(join(cwd, 'other'), 'utf8'), 'after')
        assert.deepEqual(await readFile(local), bytes)
      }
      ok(true, '冲突检测 7 种形态（exact/ancestor/descendant/mixed/sibling/file-to-dir/dir-to-file）全部通过')

      for (const isGit of [true, false]) {
        const cwd = isGit ? await makeRepo('hidden-git') : join(root, 'hidden-plain')
        await mkdir(join(cwd, 'local'), { recursive: true })
        await writeFile(join(cwd, '.gitignore'), 'local/\n')
        await writeFile(join(cwd, 'local', 'private'), bytes)
        const hidden = await cp.captureCheckpoint(cwd, 's', 'ignored')
        await unlink(join(cwd, '.gitignore'))
        assert.equal((await cp.previewCheckpoint(cwd, hidden.id)).ok, false)
        assert.equal((await cp.restoreCheckpoint(cwd, hidden.id, 's')).ok, false)
        assert.deepEqual(await readFile(join(cwd, 'local', 'private')), bytes)
      }
      const undoCwd = await makeRepo('undo')
      await writeFile(join(undoCwd, '.gitignore'), 'config\n')
      const orig = await cp.captureCheckpoint(undoCwd, 's', 'before')
      await unlink(join(undoCwd, '.gitignore'))
      await writeFile(join(undoCwd, 'config'), 'snapshot')
      const rb = await cp.restoreCheckpoint(undoCwd, orig.id, 's')
      assert.ok(rb.ok && rb.undoId && (await cp.previewCheckpoint(undoCwd, rb.undoId)).ok)
      await writeFile(join(undoCwd, 'config'), bytes)
      const undo = await cp.restoreCheckpoint(undoCwd, rb.undoId, 's')
      ok(undo.ok === false && undo.mayHaveChanged === undefined && (await readFile(join(undoCwd, 'config'))).equals(bytes), '忽略规则变化与预览后新建冲突阻止 undo')

      const failing = await compile('src/main/checkpoints.ts', {
        plugins: [{ name: 'fail-worktree-update', setup(b) {
          b.onResolve({ filter: /^\.\/git-service$/ }, () => ({ path: 'git', namespace: 'fail-update' }))
          b.onLoad({ filter: /.*/, namespace: 'fail-update' }, () => ({
            contents: `import { gitRun as run } from './src/main/git-service.ts'; export const gitRun = async (cwd, args, opts) => args.includes('read-tree') && args.includes('-u') ? { ok: false, stdout: '', stderr: 'busy file', error: 'busy file' } : run(cwd, args, opts)`,
            loader: 'js', resolveDir: process.cwd()
          }))
        } }]
      })
      const busy = await makeRepo('busy')
      await writeFile(join(busy, 'file'), 'old')
      const rec = await cp.captureCheckpoint(busy, 's', 'initial')
      await writeFile(join(busy, 'file'), 'current')
      const failed = await failing.restoreCheckpoint(busy, rec.id, 's')
      ok(failed.ok === false && failed.mayHaveChanged === true && !!failed.undoId && /busy file/.test(failed.error) && (await cp.restoreCheckpoint(busy, failed.undoId, 's')).ok && (await readFile(join(busy, 'file'), 'utf8')) === 'current', 'worktree 更新失败标记 mayHaveChanged 并提供可用 undo')
    })
  }

  // 4. Parallel captures & reader/lock discipline
  {
    const root = await tempDir('inkstone-checkpoint-pair-')
    await withEnv({ GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'no-global') }, async () => {
      const { dir: cwd, git: rgit } = await initGitRepo(join(root, '目录 with spaces'), { tracked: 'original\n', '.gitignore': 'ignored\n' })
      const other = join(root, 'other')
      await mkdir(other)
      const text = (f) => readFile(join(cwd, f), 'utf8')
      const put = (f, c) => writeFile(join(cwd, f), c)
      await put('tracked', 'staged\n'); rgit(['add', 'tracked'])
      await put('tracked', 'dirty\r\n'); await put('untracked', 'not in user index\n'); await put('ignored', 'keep outside checkpoint')
      const userState = async () => ({ index: await readFile(join(cwd, '.git', 'index')), head: rgit(['rev-parse', 'HEAD']), refs: rgit(['show-ref']) })
      const before = await userState()
      const [first, same, separate] = await Promise.all([
        cp.captureCheckpoint(cwd, 'one', 'before'),
        cp.captureCheckpoint(cwd, 'two', 'same workspace'),
        cp.captureCheckpoint(other, 'one', 'other workspace')
      ])
      assert.ok(first && same && separate && first.id !== same.id)
      const records = JSON.parse(await readFile(join(await projectDirOf(dataRoot, cwd), 'index.json'), 'utf8')).records
      assert.equal(records.length, 2); assert.equal(records[0].sha, records[1].sha)
      assert.equal((await cp.restoreCheckpoint(other, first.id, 'one')).ok, false)
      await put('tracked', 'external edit\n'); await unlink(join(cwd, 'untracked')); await put('new', 'new\n'); await put('ignored', 'new ignored')
      assert.ok(await cp.captureCheckpoint(cwd, 'two', 'external'))
      const restored = await cp.restoreCheckpoint(cwd, first.id, 'one')
      assert.ok(restored.ok && restored.undoId && (await text('tracked')) === 'dirty\r\n' && (await text('untracked')) === 'not in user index\n' && (await text('ignored')) === 'new ignored')
      await assert.rejects(text('new'), { code: 'ENOENT' })
      assert.deepEqual(await userState(), before)
      const undo = await cp.restoreCheckpoint(cwd, restored.undoId, 'one')
      assert.ok(undo.ok && (await text('tracked')) === 'external edit\n' && (await text('new')) === 'new\n')
      await assert.rejects(text('untracked'), { code: 'ENOENT' })
      assert.deepEqual(await userState(), before)
      ok(true, '并发多会话抓取、还原、撤销不触碰用户 .git index/refs')

      const isolated = await compile('src/main/checkpoints.ts', {
        plugins: [{ name: 'parallel-checkpoint', setup(b) {
          b.onResolve({ filter: /^\.\/git-service$/ }, () => ({ path: 'git', namespace: 'stub' }))
          b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const gitRun = (...args) => globalThis.__captureGit(...args)', loader: 'js' }))
        } }]
      })
      try {
        for (const failure of ['count', 'tree', 'throw', 'over-limit']) {
          const project = join(root, 'fail-' + failure)
          await mkdir(project)
          const gate = Promise.withResolvers(), entered = Promise.withResolvers()
          const calls = []
          let deadline
          globalThis.__captureGit = async (_cwd, args, opts) => {
            calls.push(args); deadline ??= opts.deadline; assert.equal(deadline, opts.deadline)
            const res = { ok: true, stdout: '', stderr: '' }
            if (args.includes('ls-files') && !args.includes('--others')) {
              if (failure === 'tree') { await gate.promise; return res }
              if (failure === 'throw') throw Error('count rejected')
              if (failure === 'over-limit') return { ...res, stdout: 'a\0'.repeat(30_001) }
              return { ...res, ok: false }
            }
            if (args.includes('write-tree')) {
              entered.resolve()
              if (failure === 'tree') return { ...res, ok: false }
              await gate.promise
              return { ...res, stdout: 'a'.repeat(40) }
            }
            return res
          }
          let done = false
          const pending = isolated.captureCheckpoint(project, 'first', 'in flight').finally(() => { done = true })
          await Promise.race([entered.promise, pending.then(() => { throw Error('write-tree never started') })])
          const started = calls.length
          assert.equal(await isolated.captureCheckpoint(project, 'second', 'queued', 5), null)
          assert.equal(calls.length, started); assert.equal(done, false)
          gate.resolve()
          assert.equal(await pending, null)
          assert.equal(calls.some((a) => a.includes('commit-tree') || a.includes('update-ref')), false)
          assert.deepEqual(await isolated.listCheckpoints(project, 'first'), [])
        }
      } finally { delete globalThis.__captureGit }
      ok(true, 'count/tree/throw/over-limit 失败均等待解锁且不发布记录')
    })
  }

  // 5. Ref pruning, corrupt-index ref retention, GC lock skip state
  {
    const data = await tempDir('yan-cp-refs-data-')
    const SMALL = 5
    await withEnv({ YAN_DATA_DIR: data }, async () => {
      const cpSmall = await compile('src/main/checkpoints.ts', {
        plugins: [{ name: 'small-max-records', setup(b) {
          b.onLoad({ filter: /main[\\/]checkpoints\.ts$/ }, async (args) => {
            const text = await readFile(args.path, 'utf8')
            assert.ok(text.includes('const MAX_RECORDS = 400'))
            return { contents: text.replace('const MAX_RECORDS = 400', `const MAX_RECORDS = ${SMALL}`), loader: 'ts' }
          })
        } }]
      })
      const refsOf = (repo) => git(['--git-dir', repo, 'for-each-ref', '--format=%(refname)', 'refs/cp/']).split('\n').filter(Boolean)
      const readIndexOf = async (dir) => JSON.parse(await readFile(join(dir, 'index.json'), 'utf8'))
      const snapshots = async (proj, session, count, label) => {
        for (let i = 0; i < count; i++) {
          await writeFile(join(proj, 'a.txt'), `${label} ${i} ${Math.random()}\n`)
          assert.ok(await cpSmall.captureCheckpoint(proj, session, `${label}-${i}`))
        }
      }
      const proj = await tempDir('yan-cp-refs-p1-')
      await snapshots(proj, 's1', SMALL + 4, 'trim')
      const dir = await projectDirOf(data, proj)
      const idx = await readIndexOf(dir)
      const refs = refsOf(join(dir, 'repo.git'))
      const alive = new Set(idx.records.map((r) => `refs/cp/${r.sha}`))
      ok(idx.records.length === SMALL && refs.length <= SMALL && refs.every((r) => alive.has(r)) && (await cpSmall.listCheckpoints(proj, 's1')).length === SMALL, '超过记录上限回收多余 ref 且保留存活 ref')

      const shared = await tempDir('yan-cp-refs-shared-')
      await writeFile(join(shared, 'a.txt'), 'same\n')
      for (let i = 0; i < SMALL + 3; i++) assert.ok(await cpSmall.captureCheckpoint(shared, 's-shared', `same-${i}`))
      const sDir = await projectDirOf(data, shared)
      const sShas = new Set((await readIndexOf(sDir)).records.map((r) => r.sha))
      ok(sShas.size === 1 && refsOf(join(sDir, 'repo.git')).join() === `refs/cp/${[...sShas][0]}`, '共用 sha 时不误删仍在使用的 ref')

      const beforeCorrupt = refsOf(join(dir, 'repo.git'))
      await writeFile(join(dir, 'index.json'), '{ not json')
      await writeFile(join(proj, 'a.txt'), `after corrupt ${Math.random()}\n`)
      assert.ok(await cpSmall.captureCheckpoint(proj, 's1', 'after-corrupt'))
      const afterCorrupt = new Set(refsOf(join(dir, 'repo.git')))
      await cpSmall.pruneCheckpoints(Date.now())
      ok(beforeCorrupt.every((r) => afterCorrupt.has(r)) && (await readdir(dir)).some((n) => n.startsWith('index.json.corrupt-')) && refsOf(join(dir, 'repo.git')).length === afterCorrupt.size, '索引损坏重置与 prune 保留旧 ref')

      const proj2 = await tempDir('yan-cp-refs-p2-')
      await snapshots(proj2, 's2', 3, 'orphan')
      const d2 = await projectDirOf(data, proj2), repo2 = join(d2, 'repo.git')
      const idx2 = await readIndexOf(d2)
      const orphan = idx2.records[0].sha
      await writeFile(join(d2, 'index.json'), JSON.stringify({ ...idx2, records: idx2.records.slice(1) }))
      await cpSmall.pruneCheckpoints(Date.now())
      ok(refsOf(repo2).length === 2 && !refsOf(repo2).includes(`refs/cp/${orphan}`), '索引可信时 prune 回收孤儿 ref')
      const idx2b = await readIndexOf(d2)
      idx2b.records[0].at = Date.now() - 40 * 24 * 60 * 60 * 1000
      const expSha = idx2b.records[0].sha
      await writeFile(join(d2, 'index.json'), JSON.stringify(idx2b))
      await cpSmall.pruneCheckpoints(Date.now())
      ok(!refsOf(repo2).includes(`refs/cp/${expSha}`) && refsOf(repo2).includes(`refs/cp/${idx2b.records[1].sha}`) && (await readIndexOf(d2)).records.length === 1, 'prune 剔除过期记录及 ref')

      const proj3 = await tempDir('yan-cp-refs-p3-')
      for (let i = 0; i < 120; i++) await writeFile(join(proj3, `f${i}.txt`), `file ${i}\n`)
      await snapshots(proj3, 's3', 3, 'gc')
      const d3 = await projectDirOf(data, proj3), idx3 = await readIndexOf(d3)
      idx3.records[0].at = Date.now() - 40 * 24 * 60 * 60 * 1000
      await writeFile(join(d3, 'index.json'), JSON.stringify(idx3))
      const warnings = [], origWarn = console.warn
      console.warn = (...a) => warnings.push(a.join(' '))
      let saw = false
      try {
        const pruning = cpSmall.pruneCheckpoints(Date.now())
        for (let i = 0; i < 400 && !saw; i++) {
          if ((await cpSmall.captureCheckpoint(proj3, 's3', 'during-gc', 5)) === null && cpSmall.checkpointSkipState(proj3)?.reason === 'maintenance') saw = true
          await sleep(2)
        }
        await pruning
      } finally { console.warn = origWarn }
      await writeFile(join(proj3, 'f0.txt'), `after gc ${Math.random()}\n`)
      ok(saw && warnings.some((l) => /checkpoint skipped.*held by gc/.test(l)) && cpSmall.checkpointSkipState(proj3).count >= 1 && !!(await cpSmall.captureCheckpoint(proj3, 's3', 'after-gc')), 'gc 占锁跳过并记录 skip 状态，结束后恢复')
    })
  }

  // 6. Session changes listing, diff, per-file revert & oversized guards
  {
    const proj = await tempDir('yan-cps-proj-')
    await withEnv({}, async () => {
      const data = dataRoot
      await writeFile(join(proj, 'keep.txt'), 'K1\n')
      await writeFile(join(proj, 'edit.txt'), 'E1\nE2\n')
      await writeFile(join(proj, 'gone.txt'), 'G1\n')
      await mkdir(join(proj, 'sub'))
      await writeFile(join(proj, 'sub', 'deep.txt'), 'D1\n')
      const none = await cp.listSessionChanges(proj, 'sess-a')
      ok(none.ok && none.since === null && none.files.length === 0, '无存档会话列出改动为空')
      assert.ok(await cp.captureCheckpoint(proj, 'sess-a', '第一轮'))
      assert.ok(await cp.captureCheckpoint(proj, 'sess-b', '相同存档'))
      await writeFile(join(proj, 'edit.txt'), 'E1\nE2 changed\nE3\n')
      await rm(join(proj, 'gone.txt'))
      await writeFile(join(proj, 'new.txt'), 'N1\n')
      assert.ok(await cp.captureCheckpoint(proj, 'sess-a', '第二轮'))
      await writeFile(join(proj, 'sub', 'deep.txt'), 'D2\n')
      await writeFile(join(proj, 'sub', 'b[1].txt'), 'glob\n')
      const recordsBefore = (await cp.listCheckpoints(proj, 'sess-a')).length
      const listed = await cp.listSessionChanges(proj, 'sess-a')
      const byPath = new Map(listed.files.map((f) => [f.path, f]))
      ok(listed.ok && typeof listed.since === 'number' && listed.total === 5 && byPath.get('edit.txt')?.added === 2 && byPath.get('edit.txt')?.removed === 1 && byPath.get('gone.txt')?.status === 'D' && byPath.get('new.txt')?.status === 'A' && !byPath.has('keep.txt') && (await cp.listSessionChanges(proj, 'sess-other')).since === null, '跨轮会话改动汇总正确且不跨会话借用')

      const ver = (p) => byPath.get(p)?.version
      const revert = (p) => cp.revertSessionFile(proj, 'sess-a', p, ver(p))
      const diff = await cp.sessionFileDiff(proj, 'sess-a', 'edit.txt', ver('edit.txt'))
      const globDiff = await cp.sessionFileDiff(proj, 'sess-a', 'sub/b[1].txt', ver('sub/b[1].txt'))
      ok(diff.ok && diff.patch.includes('+E2 changed') && globDiff.ok && globDiff.patch.includes('+glob') && !globDiff.patch.includes('deep.txt') && !(await cp.sessionFileDiff(proj, 'sess-a', '../outside.txt')).ok && !(await cp.sessionFileDiff(proj, 'sess-a', join(proj, 'edit.txt'))).ok, '单文件 diff 字面匹配并拦截越界/绝对路径')

      ok(!(await cp.revertSessionFile(proj, 'sess-a', 'new.txt')).ok && !(await cp.revertSessionFile(proj, 'sess-b', 'new.txt', ver('new.txt'))).ok && !(await cp.revertSessionFile(proj, 'sess-a', 'new.txt', ver('sub/b[1].txt'))).ok && !(await cp.revertSessionFile(proj, 'sess-a', 'new.txt', ver('new.txt'), () => false)).ok, '版本/会话/路径/活动会话守卫拦截')
      const indexPath = join(await projectDirOf(data, proj), 'index.json')
      const initial = await readFile(indexPath, 'utf8')
      const rot = JSON.parse(initial); rot.records[0].id += '-rotated'
      await writeFile(indexPath, JSON.stringify(rot))
      ok(!(await revert('new.txt')).ok && (await exists(join(proj, 'new.txt'))), '基线记录替换后旧确认失效')
      await writeFile(indexPath, initial)

      const editPath = join(proj, 'edit.txt'), oldTime = (await stat(editPath)).mtime
      await writeFile(editPath, 'E1\nE2 changed\nE4\n'); await utimes(editPath, oldTime, oldTime)
      ok(!(await revert('edit.txt')).ok && (await readFile(editPath, 'utf8')) === 'E1\nE2 changed\nE4\n', '同长度改写+还原时间戳仍拦截覆盖')
      await writeFile(editPath, 'E1\nE2 changed\nE3\n')
      await writeFile(join(proj, 'new.txt'), 'N2\n')
      assert.ok(!(await revert('new.txt')).ok); await writeFile(join(proj, 'new.txt'), 'N1\n')
      await writeFile(join(proj, 'gone.txt'), 'external\n')
      assert.ok(!(await revert('gone.txt')).ok); await rm(join(proj, 'gone.txt')); await mkdir(join(proj, 'gone.txt'))
      assert.ok(!(await revert('gone.txt')).ok); await rm(join(proj, 'gone.txt'), { recursive: true })
      ok((await revert('edit.txt')).ok && (await readFile(editPath, 'utf8')) === 'E1\nE2\n' && (await revert('gone.txt')).ok && (await readFile(join(proj, 'gone.txt'), 'utf8')) === 'G1\n' && (await revert('new.txt')).ok && !(await exists(join(proj, 'new.txt'))) && !(await revert('edit.txt')).ok && !(await cp.revertSessionFile(proj, 'sess-a', 'keep.txt')).ok && !(await cp.revertSessionFile(proj, 'sess-a', '../x')).ok, '单文件撤销 M/D/A 与防护边界全部通过')
      ok((await cp.listSessionChanges(proj, 'sess-a')).files.map((f) => f.path).sort().join(',') === 'sub/b[1].txt,sub/deep.txt' && (await cp.listCheckpoints(proj, 'sess-a')).length === recordsBefore, '撤销后剩余改动准确且不增存档')

      await rm(join(proj, 'sub'), { recursive: true }); await rm(join(proj, 'keep.txt'))
      const wiped = await cp.listSessionChanges(proj, 'sess-a')
      const deleted = wiped.files.find((f) => f.path === 'sub/deep.txt')
      ok(!(await cp.sessionFileDiff(proj, 'sess-a', 'sub/deep.txt', ver('sub/deep.txt'))).ok && (await cp.revertSessionFile(proj, 'sess-a', 'sub/deep.txt', deleted?.version)).ok && (await readFile(join(proj, 'sub', 'deep.txt'), 'utf8')) === 'D1\n', '删子目录后可单文件撤回并重建父目录')

      const big = Buffer.alloc(21 * 1024 * 1024, 0xa5), grow = join(proj, 'grow.bin'), shrink = join(proj, 'z-shrink.bin')
      await writeFile(grow, 'old'); await writeFile(shrink, big)
      for (let i = 0; i < 21; i++) await link(shrink, join(proj, `a-${i}.bin`))
      await writeFile(join(proj, '.gitignore'), 'omitted.txt\n'); await writeFile(join(proj, 'omitted.txt'), 'not new')
      const base = await cp.captureCheckpoint(proj, 'limits', '超过 20 个大文件')
      const stored = JSON.parse(await readFile(indexPath, 'utf8'))
      const rec = stored.records.find((r) => r.id === base.id)
      assert.ok(rec.oversized.length === 20 && !rec.oversized.includes('z-shrink.bin'))
      await rm(grow)
      const removed = (await cp.listSessionChanges(proj, 'limits')).files.find((f) => f.path === 'grow.bin')
      await writeFile(grow, big)
      ok(removed?.status === 'D' && !(await cp.revertSessionFile(proj, 'limits', 'grow.bin', removed?.version)).ok && (await readFile(grow)).equals(big), '确认后变为超限文件拒绝覆盖')
      await rm(shrink); await writeFile(shrink, 'short'); await rm(join(proj, '.gitignore')); await writeFile(join(proj, 'real-new.txt'), 'new')
      const changes = await cp.listSessionChanges(proj, 'limits'), visible = new Map(changes.files.map((f) => [f.path, f]))
      ok(changes.ok && !visible.has('grow.bin') && !visible.has('z-shrink.bin') && !visible.has('omitted.txt') && visible.get('real-new.txt')?.status === 'A', '双向越过 20 MiB 与忽略变化不误列')
      ok(!(await cp.revertSessionFile(proj, 'limits', 'z-shrink.bin', visible.get('real-new.txt')?.version)).ok && !(await cp.restoreCheckpoint(proj, base.id, 'limits')).ok && (await readFile(shrink, 'utf8')) === 'short', '基线未存档文件不被单文件撤销或整体回退删除')
      delete rec.unarchived
      await writeFile(indexPath, JSON.stringify(stored))
      const legacy = await cp.listSessionChanges(proj, 'limits')
      ok(legacy.ok && !legacy.files.some((f) => f.status === 'A') && !(await cp.revertSessionFile(proj, 'limits', 'real-new.txt', visible.get('real-new.txt')?.version)).ok, '旧记录缺少完整路径时不提供删除操作')
    })
  }
})
