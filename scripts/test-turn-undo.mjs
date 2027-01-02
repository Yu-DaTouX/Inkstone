import { runSuite, sleep, initGitRepo } from './lib/test-suite.mjs'
import { testModulePlugin } from './lib/test-module-stubs.mjs'
import { execFileSync } from 'node:child_process'
import { access, chmod, mkdir, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// 从「本轮改动」卡片撤销：只撤这个会话这一轮改的，别的会话、后面几轮、用户自己改的都留着
await runSuite(import.meta.url, async (ok, compile, { tempDir, withEnv, compileInline }) => {
  const cp = await compileInline([
    'checkpoints', 'turn-undo', 'snapshots', 'workspace-activity', 'ipc/files-ipc', 'user-edits'
  ].map((name) => `export * from './src/main/${name}'`).join('\n'), {
    electron: true, packages: 'external',
    plugins: [testModulePlugin('no-clipboard', { namespace: 'no-clipboard', imports: [[/\/message-clipboard$/, 'clipboard']], load: () => ({ loader: 'js', contents: 'export const copyMessage = () => undefined' }) })]
  })
  const exists = (path) => access(path).then(() => true, () => false)
  const text = (path) => readFile(path, 'utf8').catch(() => null)
  const listed = (items) => (items ?? []).map((item) => `${item.status ?? item.reason}:${item.path}${item.command ? '*' : ''}`).join(' ')

  const project = async (files = {}) => {
    const { dir } = await initGitRepo(await tempDir('yan-turn-undo-'), { '.gitignore': 'out/\n', 'src/a.ts': 'a1\n', 'src/b.ts': 'b1\n', 'src/c.ts': 'c1\n', ...files })
    return dir
  }
  const put = async (cwd, path, content) => {
    await mkdir(join(cwd, path, '..'), { recursive: true })
    await writeFile(join(cwd, path), content)
    const past = new Date(Date.now() - 60_000)
    await utimes(join(cwd, path), past, past)
  }

  const indexes = async () => {
    const root = join(process.env.YAN_DATA_DIR, 'checkpoints')
    return Promise.all((await readdir(root)).map(async (name) => {
      const file = join(root, name, 'index.json')
      return { ...JSON.parse(await readFile(file, 'utf8')), file }
    }))
  }

  /** root 什么都读得了，换个身份跑 */
  const unprivileged = async (cwd, run) => {
    const root = process.geteuid() === 0
    if (root) {
      execFileSync('chown', ['-R', '65534', cwd, join(process.env.YAN_DATA_DIR, '..')])
      process.seteuid(65534)
    }
    await withEnv({ GIT_CONFIG_GLOBAL: '/dev/null' }, run).finally(() => { if (root) process.seteuid(0) })
  }

  let calls = 0
  /** 一个会话：发一句话、用工具改文件、跑命令、停下 */
  const session = (cwd, key) => {
    let work
    const self = {
      async send(words) {
        await sleep(5)
        const record = await cp.captureCheckpoint(cwd, key, words, 60_000)
        await sleep(5)
        self.start()
        return record
      },
      start() { work = cp.beginWork(key, cwd) },
      async write(path, content) {
        const id = `${key}:${++calls}`
        cp.snapshotBefore(id, path, join(cwd, path))
        await mkdir(join(cwd, path, '..'), { recursive: true })
        await writeFile(join(cwd, path), content)
        work.noteWrite()
        let noted
        cp.snapshotAfter(id, (sides) => { noted = cp.noteFileWritten(cwd, key, sides) })
        await noted
      },
      /** seen：工具级的比较看到了哪些文件；太快的命令看不到 */
      async run(change, seen = []) {
        const from = Date.now()
        await sleep(5)
        await change()
        work.noteCommand()
        await cp.noteCommandChanged(cwd, key, { from, to: Date.now() }, seen.map((path) => join(cwd, path)))
      },
      async stop() {
        const worked = work.end(key)
        await sleep(5)
        return worked ? cp.noteTurnEnd(cwd, key, 60_000) : false
      }
    }
    return self
  }
  const preview = (cwd, record, files, extra = {}) => cp.previewTurnUndo(cwd, record.id, record.sessionKey, { files, ...extra })
  const undo = (cwd, record, files, extra = {}) => cp.undoTurn(cwd, record.id, 's', { files, ...extra })

  {
    const cwd = await project()
    const mine = session(cwd, 's'), other = session(cwd, 'other')
    const record = await mine.send('加个按钮')
    await mine.write('src/a.ts', 'a2\n')
    await mine.write('src/new.ts', 'new\n')
    ok(await mine.stop(), '停下来时存一份「这一轮结束时」')
    await other.send('写文档')
    await other.write('docs/guide.md', '别的会话写的\n')
    await other.write('src/b.ts', 'b2\n')
    await other.stop()
    await put(cwd, 'src/c.ts', '用户自己改的\n')
    await put(cwd, 'notes.txt', '用户自己建的\n')
    const seen = await preview(cwd, record, ['src/a.ts', 'src/new.ts'])
    ok(seen.ok && listed(seen.changes) === 'M:src/a.ts A:src/new.ts' && !seen.kept, '别的会话后来写的、用户自己改的都不列', listed(seen.changes))
    const done = await undo(cwd, record, ['src/a.ts', 'src/new.ts'])
    ok(done.ok && done.restored === 2 && await text(join(cwd, 'src/a.ts')) === 'a1\n' && !(await exists(join(cwd, 'src/new.ts'))), '这一轮改的撤掉')
    ok(await text(join(cwd, 'docs/guide.md')) === '别的会话写的\n' && await text(join(cwd, 'src/b.ts')) === 'b2\n', '别的会话写的一个不少')
    ok(await text(join(cwd, 'src/c.ts')) === '用户自己改的\n' && await text(join(cwd, 'notes.txt')) === '用户自己建的\n', '用户自己改的也不动')
    const files = ['src/a.ts', 'src/new.ts']
    ok(!(await cp.previewTurnUndo(cwd, record.id, 'other', { files })).ok && !(await cp.undoTurn(cwd, record.id, 'other', { files })).ok && !(await cp.undoRestore(cwd, done.undoId, 'other')).ok, '别的会话不能撤这个会话的一轮，也不能把它放回来')
    await other.send('接着写文档')
    await other.write('docs/more.md', '撤销之后又写的\n')
    await other.stop()
    const back = await cp.undoRestore(cwd, done.undoId, 's')
    ok(back.ok && back.restored === 2 && !back.kept && await text(join(cwd, 'src/a.ts')) === 'a2\n' && await text(join(cwd, 'src/new.ts')) === 'new\n', '放回来：只放回这两个文件')
    ok(await text(join(cwd, 'docs/more.md')) === '撤销之后又写的\n', '放回来也不动别的会话在这中间写的')
    ok((await undo(cwd, record, ['src/a.ts', 'src/new.ts'])).restored === 2, '放回来以后还能再撤')
    ok((await cp.previewCheckpoint(cwd, record.id)).total === 5, '「回到这里」照旧是整个项目回到那句之前')
  }

  {
    const cwd = await project()
    const mine = session(cwd, 's'), other = session(cwd, 'other')
    const record = await mine.send('改两个文件')
    await mine.write('src/a.ts', 'a2\n')
    await mine.write('src/b.ts', 'b2\n')
    await mine.write('src/c.ts', 'c2\n')
    await mine.stop()
    await other.send('也改 a')
    await other.write('src/a.ts', 'a2\n别的会话加的\n')
    await other.stop()
    await mine.send('下一轮改 b')
    await mine.write('src/b.ts', 'b3\n')
    await mine.stop()
    const files = ['src/a.ts', 'src/b.ts', 'src/c.ts']
    const seen = await preview(cwd, record, files)
    ok(listed(seen.changes) === 'M:src/c.ts' && listed(seen.kept) === 'other:src/a.ts later:src/b.ts', '同一个文件后来被别的会话、后面几轮改过：不动，写明是谁', `${listed(seen.changes)} | ${listed(seen.kept)}`)
    const done = await undo(cwd, record, files)
    ok(done.restored === 1 && done.kept.length === 2 && await text(join(cwd, 'src/a.ts')) === 'a2\n别的会话加的\n' && await text(join(cwd, 'src/b.ts')) === 'b3\n', '硬撤也不会盖掉后来的内容')
    await put(cwd, 'src/a.ts', 'a2\n')
    ok((await undo(cwd, record, files)).restored === 1 && await text(join(cwd, 'src/a.ts')) === 'a1\n', '后来的改动退掉以后，又能撤了')
  }

  {
    const cwd = await project({ 'gone.txt': '会被命令删掉\n', 'tool.sh': '#!/bin/sh\n' })
    if (process.platform !== 'win32') await chmod(join(cwd, 'tool.sh'), 0o755)
    const mine = session(cwd, 's')
    const record = await mine.send('改完格式化')
    await mine.write('src/a.ts', 'a2 \n')
    await mine.run(async () => {
      await writeFile(join(cwd, 'src/a.ts'), 'a2;\n')
      await writeFile(join(cwd, 'src/gen.ts'), '生成的\n')
      await writeFile(join(cwd, 'out-of-list.txt'), '生成的\n')
      await rm(join(cwd, 'gone.txt'))
      await rm(join(cwd, 'tool.sh'))
      await put(cwd, 'out/build.js', '被忽略的产物\n')
    })
    await mine.stop()
    const seen = await preview(cwd, record, ['src/a.ts'], { mentioned: ['out/build.js', 'src/b.ts'] })
    ok(listed(seen.changes) === 'D:gone.txt* A:out-of-list.txt* M:src/a.ts A:src/gen.ts* D:tool.sh*' && listed(seen.kept) === 'unsaved:out/build.js', '命令改的、删的、生成的也算这一轮，标出来；被忽略的产物说明没有记录', `${listed(seen.changes)} | ${listed(seen.kept)}`)
    const done = await undo(cwd, record, ['src/a.ts'])
    ok(done.restored === 5 && await text(join(cwd, 'src/a.ts')) === 'a1\n' && await text(join(cwd, 'gone.txt')) === '会被命令删掉\n' && !(await exists(join(cwd, 'src/gen.ts'))), '改完又被命令格式化的文件也撤得回最初')
    if (process.platform !== 'win32') ok(((await stat(join(cwd, 'tool.sh'))).mode & 0o111) !== 0, '找回来的脚本还能直接执行')
    ok(await text(join(cwd, 'out/build.js')) === '被忽略的产物\n', '被忽略的产物不动')
    const back = await cp.undoRestore(cwd, done.undoId, 's')
    ok(back.restored === 5 && await text(join(cwd, 'src/a.ts')) === 'a2;\n' && !(await exists(join(cwd, 'gone.txt'))) && await text(join(cwd, 'src/gen.ts')) === '生成的\n', '放回来：命令改的那些也放回来')
  }

  {
    const cwd = await project()
    const mine = session(cwd, 's')
    const record = await mine.send('没跑命令')
    await mine.write('src/a.ts', 'a2\n')
    await put(cwd, 'src/b.ts', '用户同时在改\n')
    await mine.write('src/c.ts', 'c2\n')
    await put(cwd, 'src/c.ts', 'c2\n用户接着改\n')
    await mine.stop()
    const seen = await preview(cwd, record, ['src/a.ts', 'src/c.ts'])
    ok(listed(seen.changes) === 'M:src/a.ts' && listed(seen.kept) === 'changed:src/c.ts', '这一轮没跑过命令：用户同时手改的不算这一轮的', `${listed(seen.changes)} | ${listed(seen.kept)}`)
  }

  {
    const cwd = await project({ 'src/d.ts': 'd1\n', 'src/e.ts': 'e1\n' })
    const mine = session(cwd, 's'), other = session(cwd, 'other')
    const record = await mine.send('左边')
    await other.send('右边')
    await mine.write('src/a.ts', 'a2\n')
    await other.write('src/b.ts', 'b2\n')
    await mine.write('src/c.ts', 'c2\n')
    await mine.run(() => writeFile(join(cwd, 'src/c.ts'), 'c2;\n'), ['src/c.ts'])
    await mine.write('src/d.ts', 'd2\n')
    await mine.run(() => writeFile(join(cwd, 'src/d.ts'), 'd2;\n'))
    await other.run(() => writeFile(join(cwd, 'src/e.ts'), 'e2\n'))
    // 别的会话跑命令的时候，这个会话正好写了 a：那一笔不是命令改的
    await cp.noteCommandChanged(cwd, 'other', { from: record.at, to: Date.now() }, [join(cwd, 'src/a.ts')])
    await mine.stop()
    await other.write('docs/after.md', '还在写\n')
    await other.stop()
    const files = ['src/a.ts', 'src/c.ts', 'src/d.ts']
    const seen = await preview(cwd, record, files)
    ok(listed(seen.changes) === 'M:src/a.ts M:src/c.ts', '两个会话同时在跑：自己写的、看得出是自己的命令改的照样撤', listed(seen.changes))
    ok(listed(seen.kept) === 'unclear:src/d.ts unclear:src/e.ts', '分不清是谁的命令改的：不动，写明', listed(seen.kept))
    await undo(cwd, record, files)
    ok(await text(join(cwd, 'src/b.ts')) === 'b2\n' && await text(join(cwd, 'src/e.ts')) === 'e2\n' && await text(join(cwd, 'docs/after.md')) === '还在写\n', '同时在跑的会话改的都还在')
  }

  {
    const cwd = await project()
    const mine = session(cwd, 's'), other = session(cwd, 'other')
    const record = await mine.send('轮流改同一个文件')
    await other.send('同时')
    await other.write('src/a.ts', '别的会话先改\n')
    await mine.write('src/a.ts', '别的会话先改\n我再加\n')
    await mine.write('src/b.ts', 'b2\n')
    await other.write('src/b.ts', 'b2\n别的会话再加\n')
    await mine.stop()
    await other.stop()
    const seen = await preview(cwd, record, ['src/a.ts', 'src/b.ts'])
    ok(seen.total === 0 && listed(seen.kept) === 'other:src/a.ts other:src/b.ts', '同一轮里和别的会话轮流改同一个文件：不动', listed(seen.kept))
  }

  {
    const cwd = await project()
    const mine = session(cwd, 's')
    const record = await mine.send('第一句')
    await mine.write('src/a.ts', 'a2\n')
    await mine.write('src/b.ts', 'b2\n')
    await sleep(5)
    const until = Date.now()
    await sleep(5)
    await mine.write('src/b.ts', 'b3\n')
    await mine.write('src/c.ts', 'c2\n')
    await mine.stop()
    const seen = await preview(cwd, record, ['src/a.ts', 'src/b.ts'], { until })
    ok(listed(seen.changes) === 'M:src/a.ts' && listed(seen.kept) === 'later:src/b.ts', '中途又插了一句：后一句改的不算前一句的', `${listed(seen.changes)} | ${listed(seen.kept)}`)
  }

  {
    const cwd = await project()
    const mine = session(cwd, 's'), other = session(cwd, 'other')
    const record = await mine.send('自动接着跑')
    await mine.write('src/a.ts', 'a2\n')
    await mine.stop()
    mine.start()
    await mine.run(() => writeFile(join(cwd, 'src/b.ts'), 'b2\n'))
    await mine.stop()
    ok(listed((await preview(cwd, record, ['src/a.ts'])).changes) === 'M:src/a.ts M:src/b.ts*', '停下又自动接着跑：以最后停下时为准')
    const answered = await mine.send('只问一句')
    ok(answered && !(await mine.stop()), '没改过文件的一轮不多存一份')
    await other.send('别的会话在两次之间写过')
    await other.write('docs/x.md', 'x\n')
    await other.stop()
    mine.start()
    await mine.run(() => writeFile(join(cwd, 'src/c.ts'), 'c2\n'))
    await mine.stop()
    const seen = await preview(cwd, answered, [])
    ok(seen.total === 0 && listed(seen.kept) === 'unclear:src/c.ts', '两次之间别的会话写过：不把它的算进来', `${listed(seen.changes)} | ${listed(seen.kept)}`)
  }

  {
    const cwd = await project()
    const mine = session(cwd, 's')
    const record = await mine.send('没赶上存结束时那份')
    await mine.write('src/a.ts', 'a2\n')
    await mine.write('src/b.ts', 'b2\n')
    await mine.run(() => writeFile(join(cwd, 'src/b.ts'), 'b2;\n'))
    const files = ['src/a.ts', 'src/b.ts']
    ok(listed((await preview(cwd, record, files)).changes) === 'M:src/a.ts' && listed((await preview(cwd, record, files)).kept) === 'changed:src/b.ts', '还没停就断了：只撤写文件工具写过、之后没变的')
    await mine.stop()
    const plain = await cp.captureCheckpoint(cwd, 'legacy', '更新之前的一轮', 60_000)
    await sleep(5)
    await put(cwd, 'src/c.ts', 'c2\n')
    ok(listed((await preview(cwd, plain, ['src/c.ts'])).changes) === 'M:src/c.ts', '更新之前的旧记录：卡片上列着的照旧能撤')
    await sleep(5)
    await cp.captureCheckpoint(cwd, 'legacy', '下一轮', 60_000)
    await put(cwd, 'src/c.ts', 'c3\n')
    ok(listed((await preview(cwd, plain, ['src/c.ts'])).kept) === 'changed:src/c.ts', '旧记录之后又变过的不动')
  }

  {
    const cwd = await project()
    const first = await cp.captureCheckpoint(cwd, 's', '先存一份', 60_000)
    await put(cwd, 'busy.txt', '存档时被占用\n')
    const mine = session(cwd, 's')
    const record = await mine.send('开头没存全')
    await mine.write('busy.txt', '改过\n')
    await mine.write('src/a.ts', 'a2\n')
    await mine.write('fresh.txt', '新建\n')
    await mine.run(() => writeFile(join(cwd, 'by-command.txt'), '命令写的\n'))
    await mine.stop()
    const index = (await indexes()).find((item) => item.cwd === cwd)
    const stored = index.records.find((item) => item.id === record.id)
    Object.assign(stored, { partial: true, sha: index.records.find((item) => item.id === first.id).sha })
    await writeFile(index.file, JSON.stringify({ ...index, file: undefined }))
    const seen = await preview(cwd, record, ['busy.txt', 'src/a.ts', 'fresh.txt'])
    ok(listed(seen.changes) === 'A:fresh.txt M:src/a.ts' && listed(seen.kept) === 'unsaved:busy.txt', '开头有文件没存进去：不把它当成新建的删掉', `${listed(seen.changes)} | ${listed(seen.kept)}`)
  }

  {
    const cwd = await project()
    await initGitRepo(join(cwd, 'lib'), { 'x.ts': 'x1\n', 'y.ts': 'y1\n' })
    const config = await text(join(cwd, '.git/config'))
    await put(cwd, 'lib/x.ts', 'x1，还没提交\n')
    await put(cwd, '.git/config', config)
    const mine = session(cwd, 's')
    const record = await mine.send('改嵌套仓库里的文件')
    await mine.write('lib/x.ts', 'x2\n')
    await mine.write('lib/new.ts', '新建\n')
    await mine.write('.git/config', `${config}[user]\n\tname = x\n`)
    await mine.run(async () => {
      await initGitRepo(join(cwd, 'cloned'), { 'z.ts': 'z1\n' })
      await put(cwd, 'cloned/z.ts', 'z1\n')
    })
    await mine.write('cloned/z.ts', 'z2\n')
    await mine.stop()
    const files = ['lib/x.ts', 'lib/new.ts', '.git/config', 'cloned/z.ts']
    const seen = await preview(cwd, record, files)
    ok(listed(seen.changes) === 'M:.git/config M:cloned/z.ts A:lib/new.ts M:lib/x.ts', '嵌套仓库和 .git 里的文件不进存档：按写文件的记录撤，不当成新建的', `${listed(seen.changes)} | ${listed(seen.kept)}`)
    const done = await undo(cwd, record, files)
    ok(done.restored === 4 && await text(join(cwd, 'lib/x.ts')) === 'x1，还没提交\n' && !(await exists(join(cwd, 'lib/new.ts'))) && await text(join(cwd, '.git/config')) === config, '改过的改回去，不删')
    ok(await text(join(cwd, 'cloned/z.ts')) === 'z1\n', '这一轮克隆下来的仓库只退改过的文件')
  }

  {
    const cwd = await project()
    const channels = new Map()
    const handle = (name, run) => channels.set(name, run)
    cp.registerFilesIpc({ handle, rawHandle: handle }, { resolveFileContext: async () => ({ ok: true, context: { cwd } }) })
    const edit = async (path, content) => {
      const view = await channels.get('yan:readEditableFile')(path, cwd)
      const saved = await channels.get('yan:writeEditableFile')(path, content, view.hash, cwd)
      ok(saved.status === 'saved', `用户在砚里保存 ${path}`)
    }
    const mine = session(cwd, 's')
    const record = await mine.send('跑命令的时候用户也在改')
    await mine.write('src/a.ts', 'a2\n')
    await edit('src/a.ts', 'a2\n用户加的\n')
    await edit('src/b.ts', '用户写的\n')
    await mine.run(() => writeFile(join(cwd, 'src/c.ts'), 'c2\n'))
    await mine.stop()
    const seen = await preview(cwd, record, ['src/a.ts'])
    ok(listed(seen.changes) === 'M:src/c.ts*' && listed(seen.kept) === 'changed:src/a.ts', '用户在砚的编辑器里保存的不算这一轮的', `${listed(seen.changes)} | ${listed(seen.kept)}`)
    await undo(cwd, record, ['src/a.ts'])
    ok(await text(join(cwd, 'src/a.ts')) === 'a2\n用户加的\n' && await text(join(cwd, 'src/b.ts')) === '用户写的\n', '用户写的都还在')
  }

  {
    const cwd = await project({ conf: 'conf1\n', lib: 'lib1\n', 'dir/a.ts': 'a\n' })
    const mine = session(cwd, 's')
    const record = await mine.send('文件换成文件夹')
    await mine.run(async () => {
      for (const path of ['conf', 'lib', 'dir']) await rm(join(cwd, path), { recursive: true })
      await put(cwd, 'conf/deep/x.ts', 'x\n')
      await put(cwd, 'lib/y.ts', 'y\n')
      await put(cwd, 'dir', '现在是文件\n')
    })
    await mine.stop()
    await put(cwd, 'lib/mine.ts', '用户后来放进去的\n')
    const seen = await preview(cwd, record, [])
    ok(listed(seen.changes) === 'D:conf* A:conf/deep/x.ts* A:dir* D:dir/a.ts* A:lib/y.ts*' && listed(seen.kept) === 'changed:lib', '文件和同名文件夹互换：列得出来，文件夹里有别的东西就不动', `${listed(seen.changes)} | ${listed(seen.kept)}`)
    const done = await undo(cwd, record, [])
    ok(done.restored === 5 && await text(join(cwd, 'conf')) === 'conf1\n' && await text(join(cwd, 'dir/a.ts')) === 'a\n' && await text(join(cwd, 'lib/mine.ts')) === '用户后来放进去的\n', '换回原来的文件，不会两头都没了', JSON.stringify(done))
    const back = await cp.undoRestore(cwd, done.undoId, 's')
    ok(back.restored === 5 && !back.kept && await text(join(cwd, 'conf/deep/x.ts')) === 'x\n' && await text(join(cwd, 'dir')) === '现在是文件\n', '放回来也一样', JSON.stringify(back))
  }

  if (process.platform !== 'win32') {
    const cwd = await project({ 'busy.txt': '很早以前的\n' })
    await cp.captureCheckpoint(cwd, 's', '先存一份', 60_000)
    await put(cwd, 'busy.txt', '用户后来改的\n')
    await put(cwd, 'src/b.ts', 'b2\n')
    // 读不了的文件代替 Windows 上被占用的
    await unprivileged(cwd, async () => {
      await chmod(join(cwd, 'busy.txt'), 0)
      const mine = session(cwd, 's')
      const record = await mine.send('开头存档时有文件被占用')
      await chmod(join(cwd, 'busy.txt'), 0o644)
      await mine.run(async () => {
        await writeFile(join(cwd, 'busy.txt'), '命令改的\n')
        await writeFile(join(cwd, 'src/b.ts'), 'b3\n')
      })
      await mine.stop()
      const seen = await preview(cwd, record, ['busy.txt'])
      ok(listed(seen.changes) === 'M:src/b.ts*' && listed(seen.kept) === 'unsaved:busy.txt', '那一份里只有它更早的样子：不拿来当这一轮开头的内容', `${listed(seen.changes)} | ${listed(seen.kept)}`)
    })

    const other = await project({ 'closed/keys.txt': '早就有的\n' })
    await unprivileged(other, async () => {
      await chmod(join(other, 'closed'), 0)
      const mine = session(other, 's')
      const record = await mine.send('开头有个文件夹打不开')
      await mine.run(() => chmod(join(other, 'closed'), 0o755))
      await mine.stop()
      ok(record && (await preview(other, record, [])).total === 0, '命令打开了权限：里面的不当成这一轮新建的删掉', listed((await preview(other, record, [])).changes))
      const back = await cp.restoreCheckpoint(other, record.id, 's')
      ok(!back.ok && await text(join(other, 'closed/keys.txt')) === '早就有的\n', '回到这里也不删', JSON.stringify(back))
    })
  }

  {
    const cwd = await project()
    await initGitRepo(join(cwd, 'lib'), { 'x.ts': 'x1\n', 'y.ts': 'y1\n' })
    const mine = session(cwd, 's')
    const nested = await mine.send('把嵌套仓库并进来')
    await mine.run(() => rm(join(cwd, 'lib/.git'), { recursive: true }))
    await mine.stop()
    ok((await preview(cwd, nested, [])).total === 0, '只去掉 .git：里面的文件不当成新建的删掉', listed((await preview(cwd, nested, [])).changes))
    const record = await mine.send('删一个')
    await mine.run(async () => {
      await rm(join(cwd, 'lib/x.ts'))
      await writeFile(join(cwd, 'lib/y.ts'), 'y2\n')
    })
    await mine.stop()
    const seen = await preview(cwd, record, [])
    ok(listed(seen.changes) === 'D:lib/x.ts* M:lib/y.ts*', '并进来以后里面的文件照常存档、能撤', listed(seen.changes))
    await undo(cwd, record, [])
    ok(await text(join(cwd, 'lib/x.ts')) === 'x1\n' && await text(join(cwd, 'lib/y.ts')) === 'y1\n', '撤得回来')
    await writeFile(join(cwd, 'src/a.ts'), 'a2\n')
    await writeFile(join(cwd, 'lib/y.ts'), 'y3\n')
    ok((await cp.listSessionChanges(cwd, 's')).files.map((file) => file.path).join() === 'src/a.ts', '会话改动里也不把它们列成新建的')
    const back = await cp.restoreCheckpoint(cwd, nested.id, 's')
    ok(back.ok && back.restored === 1 && listed(back.kept) === 'unsaved:lib' && await text(join(cwd, 'src/a.ts')) === 'a1\n' && await text(join(cwd, 'lib/x.ts')) === 'x1\n' && await text(join(cwd, 'lib/y.ts')) === 'y3\n', '回到它还是仓库的那一句：别的恢复，里面的没存过、不动', JSON.stringify(back))
    const again = await cp.undoRestore(cwd, back.undoId, 's')
    ok(again.restored === 1 && !again.kept && await text(join(cwd, 'src/a.ts')) === 'a2\n' && await text(join(cwd, 'lib/y.ts')) === 'y3\n', '放回来', JSON.stringify(again))
  }

  {
    const cwd = await project()
    for (const name of ['lib', 'kept']) await initGitRepo(join(cwd, name), { 'x.ts': 'x1\n' })
    const mine = session(cwd, 's')
    const record = await mine.send('删掉嵌套仓库')
    await mine.run(async () => {
      await rm(join(cwd, 'lib'), { recursive: true })
      await writeFile(join(cwd, 'src/a.ts'), 'a2\n')
    })
    await mine.stop()
    const turn = await preview(cwd, record, [])
    ok(listed(turn.changes) === 'M:src/a.ts*' && listed(turn.kept) === 'unsaved:lib', '删掉的嵌套仓库没有存过：撤销时写明找不回', `${listed(turn.changes)} | ${listed(turn.kept)}`)
    const seen = await cp.previewCheckpoint(cwd, record.id)
    const back = await cp.restoreCheckpoint(cwd, record.id, 's')
    ok(listed(seen.changes) === 'M:src/a.ts' && listed(seen.kept) === 'unsaved:lib' && back.restored === 1 && listed(back.kept) === 'unsaved:lib', '回到这里也写明，不说成恢复了', `${listed(seen.changes)} | ${JSON.stringify(back)}`)
    ok(await text(join(cwd, 'src/a.ts')) === 'a1\n' && await text(join(cwd, 'kept/x.ts')) === 'x1\n', '别的照常恢复')
    const again = await cp.undoRestore(cwd, back.undoId, 's')
    ok(again.restored === 1 && !again.kept && await text(join(cwd, 'src/a.ts')) === 'a2\n', '放回来')
  }

  {
    // 大项目存一份要几秒：刚读完文件、还没记下来时，别的会话写了一个文件就停了
    const indexFile = async (cwd) => join((await indexes()).find((item) => item.cwd === cwd).file, '../repo.git/index')
    const readDone = async (cwd) => {
      const file = await indexFile(cwd)
      const before = (await stat(file)).mtimeMs
      return async () => { while ((await stat(file)).mtimeMs === before) await new Promise(setImmediate) }
    }
    const cwd = await project()
    const mine = session(cwd, 's'), other = session(cwd, 'other')
    await other.send('写文档')
    await put(cwd, 'src/c.ts', 'c2\n')
    const started = await readDone(cwd)
    const sending = cp.captureCheckpoint(cwd, 's', '跑命令', 60_000)
    await started()
    await other.write('src/b.ts', '别的会话写的\n')
    await other.stop()
    const record = await sending
    await sleep(5)
    mine.start()
    await mine.run(() => writeFile(join(cwd, 'src/a.ts'), 'a2\n'))
    await mine.stop()
    const seen = await preview(cwd, record, [])
    ok(!listed(seen.changes).includes('src/b.ts'), '开头存档的那一会儿别的会话写完就停了：不算这一轮的', `${listed(seen.changes)} | ${listed(seen.kept)}`)

    const next = await mine.send('再跑命令')
    await mine.run(() => writeFile(join(cwd, 'src/a.ts'), 'a3\n'))
    const ending = mine.stop()
    await sleep(8)
    await cp.saveAsUser(cwd, 'src/c.ts', async () => {
      await writeFile(join(cwd, 'src/c.ts'), '刚停下就写的\n')
      return { status: 'saved' }
    })
    await ending
    const after = await preview(cwd, next, [])
    ok(!listed(after.changes).includes('src/c.ts'), '结束存档的那一会儿用户在砚里保存的：也不算', `${listed(after.changes)} | ${listed(after.kept)}`)
  }

  {
    const cwd = await project()
    const mine = session(cwd, 's')
    const record = await mine.send('建一个子项目')
    await mine.write('src/a.ts', 'a2\n')
    await mine.run(async () => {
      await initGitRepo(join(cwd, 'sub'), { 'main.rs': 'm1\n' }, { commit: false })
      await put(cwd, 'sub/main.rs', 'm1\n')
    })
    ok(await mine.stop(), '这一轮里 git init 了子文件夹、还没提交过：结束时那份照样存')
    ok(listed((await preview(cwd, record, ['src/a.ts'])).changes) === 'M:src/a.ts', '照样能撤')
    const next = await mine.send('接着改')
    ok(next, '之后每一句照样有存档')
    await mine.write('sub/main.rs', 'm2\n')
    await mine.write('src/b.ts', 'b2\n')
    await mine.run(() => rm(join(cwd, 'src/c.ts')))
    await mine.stop()
    const files = ['sub/main.rs', 'src/b.ts']
    ok(listed((await preview(cwd, next, files)).changes) === 'M:sub/main.rs M:src/b.ts D:src/c.ts*', '子项目里的不在存档里：按写文件的记录撤，不当成新建的删掉', listed((await preview(cwd, next, files)).changes))
    ok((await cp.restoreCheckpoint(cwd, next.id, 's')).ok && await text(join(cwd, 'src/b.ts')) === 'b1\n' && await text(join(cwd, 'sub/main.rs')) === 'm1\n', '也能回到这里')
  }

  {
    const cwd = await project()
    const mine = session(cwd, 's')
    const record = await mine.send('存档会过期')
    await mine.write('src/a.ts', 'a2\n')
    await mine.stop()
    const dir = join((await indexes()).find((item) => item.cwd === cwd).file, '..')
    const refs = async () => (await readdir(join(dir, 'repo.git', 'refs', 'cp')).catch(() => [])).length
    ok(await refs() === 2, '开头和结尾各一份')
    await cp.pruneCheckpoints(Date.now() + 29 * 24 * 60 * 60 * 1000)
    ok(await refs() === 2 && (await undo(cwd, record, ['src/a.ts'])).restored === 1, '没过期的不清，还能撤')
    await cp.pruneCheckpoints(Date.now() + 31 * 24 * 60 * 60 * 1000)
    ok(!(await exists(dir)), '过期后一起清掉')
  }

  {
    const cwd = await project()
    const mine = session(cwd, 's')
    const record = await mine.send('整个文件夹没了')
    await mine.write('src/a.ts', 'a2\n')
    await mine.stop()
    await rm(cwd, { recursive: true, force: true })
    const seen = await preview(cwd, record, ['src/a.ts'])
    ok(seen.ok && seen.folderMissing && seen.total === 4, '项目文件夹被删：还是整个恢复')
    ok((await undo(cwd, record, ['src/a.ts'])).ok && await text(join(cwd, 'src/a.ts')) === 'a1\n' && await text(join(cwd, 'src/b.ts')) === 'b1\n', '项目文件夹被删：找回全部文件')
  }

  {
    const a = cp.beginWork('one', '/tmp/yan-x/app'), b = cp.beginWork('two', '/tmp/yan-x')
    const t = Date.now()
    ok(!cp.workSince('/tmp/yan-x/app', 'one', t).shared, '别的会话只是在看、在答：不算')
    b.noteCommand()
    ok(cp.workSince('/tmp/yan-x/app', 'one', t).shared && !cp.workSince('/tmp/yan-y', 'one', t).shared, '上级文件夹里动手的会话也算同时在改')
    ok(cp.workSince('/tmp/yan-y', 'one', 1).shared, '这次启动之前的事说不清，按有别人在改算')
    ok(!a.end() && b.end('two') && !b.end(), '没动过文件的不用存；结束只算一次')
    const main = cp.beginWork('three', '/tmp/yan-z'), helper = cp.beginWork('three', '/tmp/yan-z', true)
    main.noteWrite()
    ok(!main.end() && helper.end(), '派出去的子代理还在写：等它停了再存')
  }
})
