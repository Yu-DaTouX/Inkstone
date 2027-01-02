import { runSuite, sleep, initGitRepo } from './lib/test-suite.mjs'
import { access, appendFile, mkdir, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// 被 .gitignore 忽略的文件不进检查点，撤销靠写文件工具前后的记录
await runSuite(import.meta.url, async (ok, compile, { tempDir, compileInline }) => {
  const cp = await compileInline(`export * from './src/main/checkpoints'\nexport * from './src/main/turn-undo'`)
  const snap = await compile('src/main/snapshots.ts')
  const exists = (path) => access(path).then(() => true, () => false)
  const text = (path) => readFile(path, 'utf8').catch(() => null)
  const listed = (items) => (items ?? []).map((item) => `${item.status ?? item.reason}:${item.path}`).join(' ')

  let calls = 0
  const begin = (cwd, path) => {
    const id = `turn:${++calls}`
    snap.snapshotBefore(id, path, join(cwd, path))
    return { id, cwd, path }
  }
  const finish = async ({ id, cwd }, session) => {
    let noted
    snap.snapshotAfter(id, (sides) => { noted = cp.noteFileWritten(cwd, session, sides) })
    await noted
  }
  const write = async (cwd, path, content) => {
    await mkdir(join(cwd, path, '..'), { recursive: true })
    await writeFile(join(cwd, path), content)
  }
  // 不是写文件工具写的：时间拨到一分钟前，免得被当成读晚了
  const put = async (cwd, path, content) => {
    await write(cwd, path, content)
    const past = new Date(Date.now() - 60_000)
    await utimes(join(cwd, path), past, past)
  }
  const aiWrite = async (cwd, path, content, session = 's') => {
    const call = begin(cwd, path)
    await write(cwd, path, content)
    await finish(call, session)
  }
  const turn = async (cwd, words, session = 's') => {
    await sleep(5)
    const record = await cp.captureCheckpoint(cwd, session, words, 60_000)
    await sleep(5)
    return record
  }
  const project = async (files = {}) => {
    const { dir } = await initGitRepo(await tempDir('yan-cp-edits-'), { '.gitignore': 'out/\n.env\n', 'src/a.ts': 'a1\n', ...files })
    return dir
  }

  {
    const cwd = await project()
    const binary = Buffer.from([0, 255, 13, 10, 128, 7])
    await put(cwd, '.env', 'KEY=old\r\n')
    await put(cwd, 'out/logo.bin', binary)
    await put(cwd, 'out/mine.txt', '用户自己的\n')
    const record = await turn(cwd, '全被忽略')
    await aiWrite(cwd, '.env', 'KEY=new\n')
    await aiWrite(cwd, 'out/logo.bin', Buffer.from([1, 2, 3]))
    await aiWrite(cwd, 'out/report/one.md', '# one\n')
    await aiWrite(cwd, 'out/report/one.md', '# one, again\n')
    const files = ['.env', 'out/logo.bin', join(cwd, 'out/report/one.md')]
    const preview = await cp.previewTurnUndo(cwd, record.id, 's', { files })
    ok(preview.ok && preview.total === 3 && listed(preview.changes) === 'M:.env M:out/logo.bin A:out/report/one.md' && !preview.kept, '全被忽略：预览列出会改回和会删除的文件', listed(preview.changes))
    ok(await text(join(cwd, '.env')) === 'KEY=new\n', '预览不动文件')
    const done = await cp.undoTurn(cwd, record.id, 's', { files })
    ok(done.ok && done.restored === 3 && !done.kept, '全被忽略：三个都恢复')
    ok(await text(join(cwd, '.env')) === 'KEY=old\r\n' && (await readFile(join(cwd, 'out/logo.bin'))).equals(binary), '改过的文件一个字节不差地改回，换行和二进制都不变')
    ok(!(await exists(join(cwd, 'out/report'))) && await text(join(cwd, 'out/mine.txt')) === '用户自己的\n', '新建的删掉，空文件夹一起收走，用户自己的文件不碰')
    const again = await cp.previewTurnUndo(cwd, record.id, 's', { files })
    ok(again.ok && again.total === 0 && !again.kept, '撤销过再点：没有要动的')
    const undo = await cp.undoRestore(cwd, done.undoId, 's')
    ok(undo.ok && !undo.kept && await text(join(cwd, '.env')) === 'KEY=new\n' && await text(join(cwd, 'out/report/one.md')) === '# one, again\n', '撤回来：被忽略的文件也跟着回来')
    const redo = await cp.undoTurn(cwd, record.id, 's', { files })
    ok(redo.ok && redo.restored === 3 && await text(join(cwd, '.env')) === 'KEY=old\r\n' && !(await exists(join(cwd, 'out/report'))), '撤回来之后还能再撤一次')
  }

  {
    const cwd = await project()
    const record = await turn(cwd, '一部分被忽略')
    await aiWrite(cwd, 'src/a.ts', 'a2\n')
    await aiWrite(cwd, 'src/b.ts', 'b\n')
    await aiWrite(cwd, 'out/c.js', 'c\n')
    const files = ['src/a.ts', 'src/b.ts', 'out/c.js']
    const preview = await cp.previewTurnUndo(cwd, record.id, 's', { files })
    ok(preview.total === 3 && listed(preview.changes) === 'A:out/c.js M:src/a.ts A:src/b.ts', '一部分被忽略：两种文件列在一起，不重复', listed(preview.changes))
    const done = await cp.undoTurn(cwd, record.id, 's', { files })
    ok(done.ok && done.restored === 3 && await text(join(cwd, 'src/a.ts')) === 'a1\n' && !(await exists(join(cwd, 'src/b.ts'))) && !(await exists(join(cwd, 'out'))), '一部分被忽略：全部恢复')
  }

  {
    const cwd = await tempDir('yan-cp-edits-plain-')
    await put(cwd, 'notes.md', 'n1\n')
    const plain = await turn(cwd, '不在 Git 里')
    await aiWrite(cwd, 'notes.md', 'n2\n')
    await aiWrite(cwd, 'new.md', 'new\n')
    const preview = await cp.previewTurnUndo(cwd, plain.id, 's', { files: ['notes.md', 'new.md'] })
    const done = await cp.undoTurn(cwd, plain.id, 's', { files: ['notes.md', 'new.md'] })
    ok(preview.total === 2 && !preview.kept && done.restored === 2 && await text(join(cwd, 'notes.md')) === 'n1\n' && !(await exists(join(cwd, 'new.md'))), '不在 Git 里：照旧全部恢复')
    await put(cwd, '.gitignore', 'out/\n')
    const ruled = await turn(cwd, '不在 Git 里但有忽略规则')
    await aiWrite(cwd, 'out/x.txt', 'x\n')
    ok((await cp.undoTurn(cwd, ruled.id, 's', { files: ['out/x.txt'] })).restored === 1 && !(await exists(join(cwd, 'out'))), '不在 Git 里、写了 .gitignore：被忽略的也恢复')
  }

  {
    const cwd = await project()
    await put(cwd, 'out/kept.txt', 'k1\n')
    await put(cwd, 'out/gap.txt', 'g1\n')
    const record = await turn(cwd, '之后又被改过')
    await aiWrite(cwd, 'out/kept.txt', 'k2\n')
    await aiWrite(cwd, 'out/new.txt', 'n\n')
    await aiWrite(cwd, 'out/other.txt', 'o\n')
    await aiWrite(cwd, 'out/removed.txt', 'r\n')
    await aiWrite(cwd, 'out/gap.txt', 'g2\n')
    await put(cwd, 'out/gap.txt', '用户插进来改的\n')
    await aiWrite(cwd, 'out/gap.txt', 'g3\n')
    await put(cwd, 'out/kept.txt', '用户改的\n')
    await put(cwd, 'out/new.txt', '用户接着写\n')
    await aiWrite(cwd, 'out/other.txt', '别的会话写的\n', 'another')
    await rm(join(cwd, 'out/removed.txt'))
    const files = ['kept', 'new', 'other', 'removed', 'gap'].map((name) => `out/${name}.txt`)
    const preview = await cp.previewTurnUndo(cwd, record.id, 's', { files })
    ok(preview.ok && preview.total === 0 && listed(preview.kept) === 'changed:out/gap.txt changed:out/kept.txt changed:out/new.txt other:out/other.txt', '用户、别的会话后来改过的都不动，并写明；已经删掉的不用管', listed(preview.kept))
    const done = await cp.undoTurn(cwd, record.id, 's', { files })
    ok(done.ok && done.restored === 0 && done.kept.length === 4 && await text(join(cwd, 'out/new.txt')) === '用户接着写\n' && await text(join(cwd, 'out/kept.txt')) === '用户改的\n' && await text(join(cwd, 'out/gap.txt')) === 'g3\n', '硬要恢复也不覆盖、不删')
  }

  {
    const cwd = await project()
    const first = await turn(cwd, '第一轮')
    await aiWrite(cwd, 'out/same.txt', '1\n')
    await aiWrite(cwd, 'out/first.txt', '1\n')
    await turn(cwd, '第二轮')
    await aiWrite(cwd, 'out/same.txt', '2\n')
    await aiWrite(cwd, 'out/second.txt', '2\n')
    const card = await cp.previewTurnUndo(cwd, first.id, 's', { files: ['out/same.txt', 'out/first.txt'] })
    ok(listed(card.changes) === 'A:out/first.txt' && listed(card.kept) === 'later:out/same.txt', '从卡片撤旧的一轮：只动这一轮的，后面几轮改过的写明没动，后面几轮才有的不提', `${listed(card.changes)} | ${listed(card.kept)}`)
    const whole = await cp.previewCheckpoint(cwd, first.id)
    ok(whole.total === 3 && !whole.kept, '从消息回到那句之前：后面几轮的一起恢复', listed(whole.changes))
    const done = await cp.restoreCheckpoint(cwd, first.id, 's')
    ok(done.restored === 3 && !(await exists(join(cwd, 'out'))), '后面几轮新建的也删掉')
    await turn(cwd, '回去之后重新来')
    await aiWrite(cwd, 'out/same.txt', '3\n')
    ok(listed((await cp.previewCheckpoint(cwd, first.id)).changes) === 'A:out/same.txt', '回退本身也算进记录，之后再改仍接得上')
  }

  {
    const cwd = await project()
    await put(cwd, 'out/a.txt', 'x\ny\n')
    const record = await turn(cwd, '同时改同一个文件')
    const one = begin(cwd, 'out/a.txt')
    const two = begin(cwd, 'out/a.txt')
    await write(cwd, 'out/a.txt', 'X\ny\n')
    await finish(one, 's')
    await write(cwd, 'out/a.txt', 'X\nY\n')
    await finish(two, 's')
    const three = begin(cwd, 'out/new.txt')
    const four = begin(cwd, 'out/new.txt')
    await write(cwd, 'out/new.txt', '1\n')
    await finish(three, 's')
    await write(cwd, 'out/new.txt', '2\n')
    await finish(four, 's')
    const done = await cp.undoTurn(cwd, record.id, 's', { files: ['out/a.txt', 'out/new.txt'] })
    ok(done.restored === 2 && !done.kept && await text(join(cwd, 'out/a.txt')) === 'x\ny\n' && !(await exists(join(cwd, 'out/new.txt'))), '同一条回复里同时改同一个文件：回到最初')
  }

  {
    const cwd = await project()
    await put(cwd, 'out/big.txt', 'x'.repeat(3 * 1024 * 1024))
    await put(cwd, 'out/lost.txt', 'l1\n')
    const record = await turn(cwd, '恢复不了的')
    await aiWrite(cwd, 'out/big.txt', 'small\n')
    await aiWrite(cwd, 'out/lost.txt', 'l2\n')
    await put(cwd, 'out/cli.txt', '命令行写的\n')
    await write(cwd, 'out/late.txt', '')
    await aiWrite(cwd, 'out/late.txt', '读晚了：上面那个空文件是写到一半的样子\n')
    const parallel = [begin(cwd, 'out/pair.txt')]
    await write(cwd, 'out/pair.txt', '1\n')
    parallel.push(begin(cwd, 'out/pair.txt'))
    await write(cwd, 'out/pair.txt', '2\n')
    for (const call of parallel) await finish(call, 's')
    for (const name of await readdir(join(process.env.YAN_DATA_DIR, 'checkpoints'))) {
      const edits = join(process.env.YAN_DATA_DIR, 'checkpoints', name, 'edits')
      for (const blob of await readdir(edits).catch(() => [])) if (await text(join(edits, blob)) === 'l1\n') await writeFile(join(edits, blob), '坏掉的存档')
    }
    const files = ['out/big.txt', 'out/lost.txt', 'out/cli.txt', 'out/late.txt', '../outside.txt']
    const preview = await cp.previewTurnUndo(cwd, record.id, 's', { files })
    ok(preview.ok && listed(preview.changes) === 'A:out/pair.txt' && listed(preview.kept) === 'unsaved:out/big.txt unsaved:out/cli.txt unsaved:out/late.txt unsaved:out/lost.txt', '太大、存档坏了、读晚了、不是写文件工具改的：都说没有记录；同时开始的几次里有一次读到就够', listed(preview.kept))
    const done = await cp.undoTurn(cwd, record.id, 's', { files })
    ok(done.ok && done.restored === 1 && done.kept.length === 4 && !(await exists(join(cwd, 'out/pair.txt'))) && /读晚了/.test(await text(join(cwd, 'out/late.txt'))) && await text(join(cwd, 'out/lost.txt')) === 'l2\n', '恢复不了的不动，也不报成功')
  }

  {
    const cwd = await project()
    const outside = await tempDir('yan-cp-edits-outside-')
    await writeFile(join(outside, 'real.txt'), '外面的\n')
    await put(cwd, 'out/target.txt', 't1\n')
    let linked = true
    await symlink(outside, join(cwd, 'out', 'link'), process.platform === 'win32' ? 'junction' : 'dir').catch(() => { linked = false })
    if (linked) {
      const record = await turn(cwd, '链接')
      await aiWrite(cwd, 'out/link/new.txt', '顺着链接写的\n')
      await aiWrite(cwd, 'out/link/real.txt', '改了外面的\n')
      await aiWrite(cwd, '../yan-escape.txt', '项目外\n')
      const files = ['out/link/new.txt', 'out/link/real.txt', '../yan-escape.txt']
      const done = await cp.undoTurn(cwd, record.id, 's', { files })
      ok(done.ok && done.restored === 0 && listed(done.kept) === 'link:out/link/new.txt link:out/link/real.txt' && await text(join(outside, 'real.txt')) === '改了外面的\n' && await exists(join(outside, 'new.txt')), '不顺着链接改到项目外面', listed(done.kept))
      ok(await exists(join(cwd, '../yan-escape.txt')), '项目外的文件不记也不动')
      await rm(join(cwd, '../yan-escape.txt'), { force: true })
    } else console.log('（这台机器不能建链接，跳过链接用例）')
  }

  {
    const cwd = await project({ '.gitignore': 'nothing\n' })
    const record = await turn(cwd, '中途才加忽略规则')
    await aiWrite(cwd, 'dist/x.js', 'x\n')
    await aiWrite(cwd, '.gitignore', 'dist/\n')
    const files = ['dist/x.js', '.gitignore']
    ok(listed((await cp.previewTurnUndo(cwd, record.id, 's', { files })).changes) === 'M:.gitignore A:dist/x.js', '写完才被忽略的文件也列出来')
    const done = await cp.undoTurn(cwd, record.id, 's', { files })
    ok(done.restored === 2 && !(await exists(join(cwd, 'dist'))) && await text(join(cwd, '.gitignore')) === 'nothing\n', '写完才被忽略的文件也恢复')
    ok((await cp.undoRestore(cwd, done.undoId, 's')).ok && await text(join(cwd, 'dist/x.js')) === 'x\n' && await text(join(cwd, '.gitignore')) === 'dist/\n', '忽略规则和文件一起撤回来')
  }

  {
    const cwd = await project()
    await put(cwd, 'out/old.txt', '旧的忽略内容\n')
    await turn(cwd, '清理')
    await aiWrite(cwd, 'src/a.ts', '进了存档的不另存\n')
    await aiWrite(cwd, 'out/old.txt', '新\n')
    const root = join(process.env.YAN_DATA_DIR, 'checkpoints')
    const dirs = await Promise.all((await readdir(root)).map(async (name) => ({ dir: join(root, name), cwd: JSON.parse(await readFile(join(root, name, 'index.json'), 'utf8')).cwd })))
    const { dir } = dirs.find((item) => item.cwd === cwd)
    const blobs = async () => Promise.all((await readdir(join(dir, 'edits')).catch(() => [])).map((name) => text(join(dir, 'edits', name))))
    ok((await blobs()).join() === '旧的忽略内容\n', '只另存被忽略文件改之前的内容')
    await appendFile(join(dir, 'edits.jsonl'), '\n{"写了一半')
    await aiWrite(cwd, 'out/after.txt', '断电之后\n')
    ok((await cp.previewCheckpoint(cwd, (await cp.listCheckpoints(cwd, 's'))[0].id)).total === 3, '有一条没写完，前后的记录都还在')
    await cp.pruneCheckpoints(Date.now() + 29 * 24 * 60 * 60 * 1000)
    ok((await blobs()).length === 1, '没过期的记录留着')
    const index = JSON.parse(await readFile(join(dir, 'index.json'), 'utf8'))
    index.records[0].at += 60_000
    index.records[0].since += 60_000
    await writeFile(join(dir, 'index.json'), JSON.stringify(index))
    await cp.pruneCheckpoints()
    ok((await blobs()).length === 0 && await text(join(dir, 'edits.jsonl')) === '', '检查点清掉后，记录和另存的内容一起清掉')
  }
})
