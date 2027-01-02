import { buildTest, runSuite, sleep, initGitRepo } from './lib/test-suite.mjs'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { appendFile, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// 撤销写到一半写不下去（用单文件大小上限代替磁盘满）：不丢内容，腾出地方后能接着撤、能放回来
await runSuite(import.meta.url, async (ok, _compile, { tempDir }) => {
  if (process.platform === 'win32') {
    ok(true, 'Windows 没有单文件大小上限，跳过')
    return
  }
  const build = await mkdtemp(resolve('node_modules/.inkstone-test-build-'))
  try {
    const file = join(build, 'module.mjs')
    await buildTest(null, file, { stdin: {
      contents: ['checkpoints', 'turn-undo', 'snapshots', 'workspace-activity'].map((name) => `export * from './src/main/${name}'`).join('\n'),
      resolveDir: process.cwd(), loader: 'ts'
    } })
    const cp = await import(pathToFileURL(file).href)
    const full = (call, ...args) => {
      const code = `const cp = await import(${JSON.stringify(pathToFileURL(file).href)}); console.log(JSON.stringify(await cp[${JSON.stringify(call)}](...${JSON.stringify(args)})))`
      const run = spawnSync('bash', ['-c', `trap '' XFSZ; ulimit -f 100; exec "$0" --input-type=module -e "$1"`, process.execPath, code], { encoding: 'utf8' })
      if (run.status !== 0) throw new Error(run.stderr)
      return JSON.parse(run.stdout)
    }
    const text = (path) => readFile(path, 'utf8').catch(() => null)
    const turn = async (before, after) => {
      const { dir: cwd } = await initGitRepo(await tempDir('yan-undo-full-'), { '.gitignore': '.env\n', 'a.txt': before, 'b.txt': 'b1\n' })
      const record = await cp.captureCheckpoint(cwd, 's', '改文件', 60_000)
      await sleep(5)
      const work = cp.beginWork('s', cwd)
      for (const [path, content] of [['a.txt', after], ['b.txt', 'b2\n']]) {
        cp.snapshotBefore(path, path, join(cwd, path), Date.now() + 60_000)
        await writeFile(join(cwd, path), content)
        work.noteWrite()
        let noted
        cp.snapshotAfter(path, (sides) => { noted = cp.noteFileWritten(cwd, 's', sides) })
        await noted
      }
      work.end('s')
      await sleep(5)
      await cp.noteTurnEnd(cwd, 's', 60_000)
      return { cwd, file: join(cwd, 'a.txt'), undo: [cwd, record.id, 's', { files: ['a.txt', 'b.txt'] }] }
    }

    {
      const now = '这一轮写的'.repeat(20_000)
      const { file: path, undo, cwd } = await turn('原来的\n', now)
      const first = full('undoTurn', ...undo)
      ok(!first.ok && await text(path) === now, '现在的内容存不下：取消，文件没动', JSON.stringify(first))
      const second = await cp.undoTurn(...undo)
      ok(second.ok && second.restored === 2 && await text(path) === '原来的\n', '腾出地方后再撤')
      const back = await cp.undoRestore(cwd, second.undoId, 's')
      ok(back.restored === 2 && !back.kept && await text(path) === now, '还能放回来：上次存了一半的那份不算数', JSON.stringify(back.kept))
    }

    {
      const before = '原来的'.repeat(30_000), now = '这一轮写的\n'
      const { file: path, undo, cwd } = await turn(before, now)
      await cp.undoRestore(cwd, (await cp.undoTurn(...undo)).undoId, 's')
      const half = full('undoTurn', ...undo)
      ok(half.ok && half.restored === 1 && half.kept?.[0]?.reason === 'failed' && await text(path) === now, '写回原来的内容时写不下：这个文件保持撤销前的样子', `${JSON.stringify(half)} ${(await text(path)).length}`)
      const back = await cp.undoRestore(cwd, half.undoId, 's')
      ok(back.restored === 1 && !back.kept && await text(path) === now && await text(join(cwd, 'b.txt')) === 'b2\n', '放回来：撤成的那个放回去，没撤成的不用动', JSON.stringify(back.kept))
      ok((await cp.undoTurn(...undo)).restored === 2 && await text(path) === before, '腾出地方后能整轮撤掉')
    }

    {
      const { file: path, undo, cwd } = await turn('原来的\n', '这一轮写的\n')
      const secret = join(cwd, '.env')
      cp.snapshotBefore('env', '.env', secret)
      await writeFile(secret, 'KEY=1\n')
      let noted
      cp.snapshotAfter('env', (sides) => { noted = cp.noteFileWritten(cwd, 's', sides) })
      await noted
      const [name] = (await readdir(join(process.env.YAN_DATA_DIR, 'checkpoints'), { recursive: true })).filter((item) => item.endsWith('edits.jsonl') && readFileSync(join(process.env.YAN_DATA_DIR, 'checkpoints', item), 'utf8').includes('.env'))
      await appendFile(join(process.env.YAN_DATA_DIR, 'checkpoints', name), '\n'.repeat(110 * 1024))
      const back = full('restoreCheckpoint', cwd, undo[1], 's')
      ok(back.ok && back.undoId && back.kept?.[0]?.path === '.env' && back.kept[0].reason === 'failed' && await text(path) === '原来的\n', '回到这里：项目已经退回去了，被忽略的文件记不下账就留着，照样给出「放回来」', JSON.stringify(back))
      ok((await cp.undoRestore(cwd, back.undoId, 's')).ok && await text(path) === '这一轮写的\n', '能放回来')
    }
  } finally {
    await rm(build, { recursive: true, force: true })
  }
})
