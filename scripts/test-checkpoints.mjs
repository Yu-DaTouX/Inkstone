import './lib/test-isolate.mjs'
import { mkdtemp, mkdir, readFile, readdir, rm, stat, utimes, writeFile, access } from 'node:fs/promises'
import { spawn, spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from '../node_modules/esbuild/lib/main.js'

const data = await mkdtemp(join(tmpdir(), 'yan-cp-data-'))
const proj = await mkdtemp(join(tmpdir(), 'yan-cp-proj-'))
process.env.YAN_DATA_DIR = data

let failed = 0
const ok = (cond, name, extra = '') => {
  if (!cond) failed += 1
  console.log(`${cond ? '✓' : '✗'} ${name}${extra ? `  ${extra}` : ''}`)
}
const exists = (p) => access(p).then(() => true, () => false)
const read = (p) => readFile(p, 'utf8')
const indexDirOf = async (project) => {
  const root = join(data, 'checkpoints')
  for (const name of await readdir(root).catch(() => [])) {
    const dir = join(root, name)
    try {
      const parsed = JSON.parse(await read(join(dir, 'index.json')))
      if (parsed?.cwd && resolve(parsed.cwd).toLowerCase() === resolve(project).toLowerCase()) return { dir, index: parsed }
    } catch {
    }
  }
  return null
}

await build({ entryPoints: ['src/main/checkpoints.ts'], outfile: 'out/test/checkpoints.mjs', bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' })
const cp = await import(pathToFileURL(resolve('out/test/checkpoints.mjs')).href)
await build({ entryPoints: ['src/shared/checkpoints.ts'], outfile: 'out/test/checkpoints-shared.mjs', bundle: true, format: 'esm', platform: 'neutral', logLevel: 'silent' })
const shared = await import(pathToFileURL(resolve('out/test/checkpoints-shared.mjs')).href)

{
  const { textFingerprint, matchCheckpoint } = shared
  const rec = (id, at, text, kind = 'turn') => ({ id, sessionKey: 's', at, textHash: textFingerprint(text), preview: text, kind })
  const records = [rec('r1', 1_000_000, '修一下登录'), rec('r2', 2_000_000, '修一下登录'), rec('r3', 3_000_000, '另一句'), rec('u1', 1_000_100, '修一下登录', 'restore')]
  ok(matchCheckpoint(records, '修一下登录', 1_000_500)?.id === 'r1', '匹配：同一句话取时间最近的那个检查点')
  ok(matchCheckpoint(records, '  修一下登录\n', 2_000_300)?.id === 'r2', '匹配：空白差异不影响')
  ok(matchCheckpoint(records, '没发过的话', 1_000_500) === null, '匹配：指纹不一致不猜')
  ok(matchCheckpoint(records, '修一下登录', 1_000_000 + 11 * 60_000 + 5_000_000) === null, '匹配：时间差太大不猜')
  ok(matchCheckpoint(records, '修一下登录', 1_000_100)?.kind === 'turn', '匹配：回退前自动存的快照（restore）不当作回合检查点')
  ok(matchCheckpoint(records, '修一下登录', undefined) === null, '匹配：无时间戳且有重名回合，不选第一条')
  ok(matchCheckpoint(records, '另一句', undefined)?.id === 'r3', '匹配：无时间戳但只有一个候选仍可撤销')
  ok(matchCheckpoint(records, '修一下登录', 1_500_000) === null, '匹配：两个候选与消息等距时不猜')
  ok(matchCheckpoint([...records, rec('r4', 1_500_010, '修一下登录')], '修一下登录', 1_500_000)?.id === 'r4', '匹配：并列之后还有更近的唯一候选时正常选中')
  ok(textFingerprint('a  b') === textFingerprint(' a b '), '指纹：压缩空白后相同')
}

try {
  await writeFile(join(proj, '.gitignore'), 'ignored.log\n')
  await writeFile(join(proj, 'a.txt'), 'A1\n')
  await mkdir(join(proj, 'sub'))
  await writeFile(join(proj, 'sub', 'b.txt'), 'B1\n')
  await writeFile(join(proj, 'ignored.log'), 'log1\n')
  await mkdir(join(proj, 'node_modules'))
  await writeFile(join(proj, 'node_modules', 'x.js'), 'x\n')

  ok(await cp.captureCheckpoint(proj, 'sess-1', '零预算不写入', 0) === null, '零预算直接跳过检查点')
  ok((await cp.listCheckpoints(proj, 'sess-1')).length === 0, '跳过后不留下检查点记录')
  const c1 = await cp.captureCheckpoint(proj, 'sess-1', '第一轮：改 a')
  ok(!!c1 && c1.kind === 'turn' && c1.sessionKey === 'sess-1', '发消息前能存下检查点')

  await writeFile(join(proj, 'a.txt'), 'A2 changed\n')
  await rm(join(proj, 'sub', 'b.txt'))
  await writeFile(join(proj, 'new.txt'), 'NEW\n')
  await writeFile(join(proj, 'ignored.log'), 'log2\n')
  const c2 = await cp.captureCheckpoint(proj, 'sess-1', '第二轮：再改')
  ok(!!c2 && c2.id !== c1.id, '每一轮各有自己的检查点')

  const list = await cp.listCheckpoints(proj, 'sess-1')
  ok(list.length === 2 && list[0].id === c1.id, '按会话列出检查点（旧的在前）')
  ok((await cp.listCheckpoints(proj, 'other')).length === 0, '别的会话看不到')
  ok(!('sha' in list[0]), '界面看不到内部的快照提交号')

  const preview = await cp.previewCheckpoint(proj, c1.id)
  const by = Object.fromEntries(preview.changes.map((c) => [c.path, c.status]))
  ok(preview.ok && by['a.txt'] === 'M', '预览：被改过的文件标 M')
  ok(by['sub/b.txt'] === 'D', '预览：被删掉的文件回退后会恢复（D）')
  ok(by['new.txt'] === 'A', '预览：之后新建的文件回退后会被删（A）')
  ok(!('ignored.log' in by) && !Object.keys(by).some((p) => p.startsWith('node_modules')), '预览：被忽略的文件和 node_modules 不在其中')
  ok((await read(join(proj, 'a.txt'))) === 'A2 changed\n', '预览不改任何文件')

  const res = await cp.restoreCheckpoint(proj, c1.id, 'sess-1')
  ok(res.ok && !!res.undoId && res.restored >= 3, '回退成功并给出撤销点', `restored=${res.restored}`)
  ok((await read(join(proj, 'a.txt'))) === 'A1\n', '回退：改过的文件恢复')
  ok(await exists(join(proj, 'sub', 'b.txt')), '回退：被删的文件恢复')
  ok(!(await exists(join(proj, 'new.txt'))), '回退：之后新建的文件被删除')
  ok((await read(join(proj, 'ignored.log'))) === 'log2\n', '回退：被 .gitignore 忽略的文件不动')
  ok(await exists(join(proj, 'node_modules', 'x.js')), '回退：node_modules 不动')

  const undo = await cp.restoreCheckpoint(proj, res.undoId, 'sess-1')
  ok(undo.ok, '撤销回退成功')
  ok((await read(join(proj, 'a.txt'))) === 'A2 changed\n' && (await exists(join(proj, 'new.txt'))) && !(await exists(join(proj, 'sub', 'b.txt'))), '撤销：回到回退之前的样子')

  const again = await cp.captureCheckpoint(proj, 'sess-1', '第三轮：没有改动')
  ok(!!again, '没有改动的回合也有检查点')
  {
    const { dir, index } = await indexDirOf(proj)
    const repo = join(dir, 'repo.git')
    const ref = 'refs/cp/' + index.lastSha
    const git = (...args) => spawnSync('git', ['--git-dir', repo, ...args], { encoding: 'utf8', windowsHide: true })
    const writer = spawn('git', ['--git-dir', repo, 'update-ref', '--stdin'], { windowsHide: true })
    const lines = createInterface({ input: writer.stdout })[Symbol.asyncIterator]()
    const exited = new Promise(resolve => writer.on('close', resolve))
    try {
      writer.stdin.write(`start\ndelete ${ref}\nprepare\n`)
      if ((await lines.next()).value !== 'start: ok' || (await lines.next()).value !== 'prepare: ok') throw new Error('外部 Git 未锁住检查点引用')
      const blocked = await cp.captureCheckpoint(proj, 'sess-1', '外部正删除引用')
      ok(!blocked && (await cp.listCheckpoints(proj, 'sess-1')).length === index.records.length, '外部 Git 持有删除事务时不发布未受保护的检查点')
    } finally {
      writer.stdin.end('commit\n')
      if (await exited !== 0) throw new Error('外部 Git 未完成删除')
    }
    const repaired = await cp.captureCheckpoint(proj, 'sess-1', '外部删除后重用')
    ok(repaired && git('rev-parse', '--verify', ref).stdout.trim() === index.lastSha, '复用快照时恢复被外部 Git 删除的引用')
  }
  const gone = await cp.restoreCheckpoint(proj, 'no-such-id', 'sess-1')
  ok(!gone.ok && /找不到/.test(gone.error ?? ''), '不存在的检查点：明确报错、不动文件')

  ok(cp.isCheckpointableDir(proj) && !cp.isCheckpointableDir(process.env.USERPROFILE || process.env.HOME || '/'), '家目录不做检查点')
  ok((await cp.captureCheckpoint(join(proj, 'does-not-exist'), 's', 'x')) === null, '目录不存在：不做、不抛错')

  {
    const big = await mkdtemp(join(tmpdir(), 'yan-cp-big-'))
    try {
      await writeFile(join(big, 'small.txt'), 'S1\n')
      await writeFile(join(big, 'grow.bin'), 'tiny\n')
      const b1 = await cp.captureCheckpoint(big, 'sess-big', '大文件前')
      ok(!!b1, '大文件：小文件阶段正常存检查点')
      await mkdir(join(big, 'Paks'))
      await writeFile(join(big, 'Paks', 'game.pak'), Buffer.alloc(21 * 1024 * 1024, 7))
      await writeFile(join(big, 'grow.bin'), Buffer.alloc(21 * 1024 * 1024, 9))
      await writeFile(join(big, 'small.txt'), 'S2\n')
      const b2 = await cp.captureCheckpoint(big, 'sess-big', '大文件后')
      ok(!!b2, '大文件：有超大文件时仍为其余文件存检查点')
      const pv = await cp.previewCheckpoint(big, b1.id)
      const paths = Object.fromEntries(pv.changes.map((c) => [c.path, c.status]))
      ok(pv.ok && paths['small.txt'] === 'M', '大文件：普通文件改动照常记录')
      ok(!('Paks/game.pak' in paths), '大文件：新出现的超大文件不进快照')
      ok(!('grow.bin' in paths), '大文件：已跟踪文件变大后，预览不列它')
      const res = await cp.restoreCheckpoint(big, b1.id, 'sess-big')
      ok(res.ok && (await read(join(big, 'small.txt'))) === 'S1\n', '大文件：回退恢复普通文件', JSON.stringify(res))
      ok((await readFile(join(big, 'Paks', 'game.pak'))).length === 21 * 1024 * 1024, '大文件：回退不删、不改超大文件')
      ok((await readFile(join(big, 'grow.bin'))).length === 21 * 1024 * 1024, '大文件：回退不用旧内容覆盖变大的文件')
      const undoBig = await cp.restoreCheckpoint(big, res.undoId, 'sess-big')
      ok(undoBig.ok && (await read(join(big, 'small.txt'))) === 'S2\n', '大文件：撤销回退正常')
      const repoDir = (await readdir(join(data, 'checkpoints'))).map((n) => join(data, 'checkpoints', n, 'repo.git'))
      let stored = 0
      for (const r of repoDir) {
        for (const e of await readdir(join(r, 'objects'), { withFileTypes: true, recursive: true })) {
          if (e.isFile()) stored += (await stat(join(e.parentPath ?? e.path, e.name))).size
        }
      }
      ok(stored < 5 * 1024 * 1024, '大文件：检查点仓库没有存下超大文件内容', `${stored} bytes`)

      const fit = await cp.assessCheckpointFit(big)
      ok(fit && !fit.fits && fit.oversizedFiles === 2 && fit.largest?.bytes === 21 * 1024 * 1024, '目录评估：超大文件判为不合适', JSON.stringify(fit))
      const fine = await cp.assessCheckpointFit(proj)
      ok(fine?.fits === true && fine.oversizedFiles === 0, '目录评估：普通项目判为合适', JSON.stringify(fine))
      ok((await cp.assessCheckpointFit(process.env.USERPROFILE || process.env.HOME || '/')) === null, '目录评估：家目录不评估')

      const packDir = join(repoDir[0], 'objects', 'pack')
      await mkdir(packDir, { recursive: true })
      const stale = join(packDir, 'tmp_pack_STALE01')
      const fresh = join(packDir, 'tmp_pack_FRESH01')
      await writeFile(stale, 'x')
      await writeFile(fresh, 'y')
      const old = new Date(Date.now() - 60 * 60 * 1000)
      await utimes(stale, old, old)
      await cp.pruneCheckpoints()
      ok(!(await exists(stale)), '残留：超过 10 分钟的 tmp_pack 被清掉')
      ok(await exists(fresh), '残留：正在写入的 tmp_pack 不动')
      await rm(fresh, { force: true })
    } finally {
      await rm(big, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  await cp.pruneCheckpoints(Date.now() + 31 * 24 * 3600 * 1000)
  ok((await cp.listCheckpoints(proj, 'sess-1')).length === 0, '超过 30 天的检查点被清理')

  {
    const conc = await mkdtemp(join(tmpdir(), 'yan-cp-conc-'))
    try {
      await writeFile(join(conc, 'a.txt'), 'A\n')
      await cp.assessCheckpointFit(conc)
      const [initial] = await Promise.all([cp.captureCheckpoint(conc, 'sess-init', '首次写入'), cp.pruneCheckpoints()])
      ok(!!initial && (await cp.listCheckpoints(conc, 'sess-init')).length === 1, '首次写入尚无索引时，清理也必须等项目锁')
      const [first, second] = await Promise.all([
        cp.captureCheckpoint(conc, 'sess-a', '并发一'),
        cp.captureCheckpoint(conc, 'sess-b', '并发二')
      ])
      ok(!!first && !!second, '同一目录上的两次检查点请求都排队完成', `${!!first} ${!!second}`)
    } finally {
      await rm(conc, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  {
    const gcProj = await mkdtemp(join(tmpdir(), 'yan-cp-gc-'))
    try {
      for (const text of ['g1', 'g2', 'g3']) {
        await writeFile(join(gcProj, 'a.txt'), `${text}\n`)
        await cp.captureCheckpoint(gcProj, 'gc', text)
      }
      const writeIndex = async (dir, index) => writeFile(join(dir, 'index.json'), JSON.stringify(index))
      const day = 24 * 3600 * 1000
      const found = await indexDirOf(gcProj)
      ok(found !== null && found.index.records.length === 3, 'gc 用例准备三个检查点', String(found?.index.records.length))
      if (found) {
        const now = Date.now()
        found.index.records[0].at = now - 31 * day
        found.index.lastGcAt = now - 8 * day
        await writeIndex(found.dir, found.index)
        await cp.pruneCheckpoints(now)
        const first = JSON.parse(await read(join(found.dir, 'index.json')))
        ok(first.records.length === 2, '过期检查点被清理', String(first.records.length))
        ok(typeof first.lastGcAt === 'number' && Math.abs(first.lastGcAt - now) < 1000, '距上次 gc 超过 7 天后执行 gc 并记录时间')

        // 时钟回拨时最后写入的不一定是时间最新的一条。
        first.records.at(-1).at = now - 31 * day
        await writeIndex(found.dir, first)
        await cp.pruneCheckpoints(now + 60_000)
        const second = JSON.parse(await read(join(found.dir, 'index.json')))
        ok(second.records.length === 1, '第二次过期检查点也被清理', String(second.records.length))
        ok(second.lastGcAt === first.lastGcAt, '同一天内不再重复 gc')
        const again = await cp.captureCheckpoint(gcProj, 'gc', '清理后未改文件')
        const next = await indexDirOf(gcProj)
        const sha = next.index.records.at(-1).sha
        const ref = spawnSync('git', ['--git-dir', join(found.dir, 'repo.git'), 'rev-parse', '--verify', 'refs/cp/' + sha], { encoding: 'utf8', windowsHide: true })
        ok(again && ref.stdout.trim() === sha, '时钟回拨后即使最后一次快照先过期，新检查点也有有效引用')
      }
    } finally {
      await rm(gcProj, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  {
    const refProj = await mkdtemp(join(tmpdir(), 'yan-cp-reftable-'))
    const config = join(data, 'reftable.gitconfig')
    const before = process.env.GIT_CONFIG_GLOBAL
    try {
      await writeFile(config, '[init]\n\tdefaultRefFormat = reftable\n')
      process.env.GIT_CONFIG_GLOBAL = config
      await writeFile(join(refProj, 'a.txt'), 'A1\n')
      const saved = await cp.captureCheckpoint(refProj, 'ref-sess', '第一轮')
      const found = await indexDirOf(refProj)
      const repo = found && join(found.dir, 'repo.git')
      if (!repo || !(await exists(join(repo, 'reftable')))) console.log('- 本机 Git 不支持 reftable，跳过')
      else {
        const refs = spawnSync('git', ['--git-dir', repo, 'for-each-ref', '--format=%(refname)', 'refs/cp/'], { encoding: 'utf8', windowsHide: true })
        ok(!!saved && refs.stdout.trim().split('\n').filter(Boolean).length === 1, 'reftable 仓：Git 自己认得检查点引用，清理时不会丢', refs.stdout.trim() || refs.stderr.trim())
      }
    } finally {
      if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL
      else process.env.GIT_CONFIG_GLOBAL = before
      await rm(refProj, { recursive: true, force: true }).catch(() => undefined)
    }
  }
} finally {
  await rm(data, { recursive: true, force: true }).catch(() => undefined)
  await rm(proj, { recursive: true, force: true }).catch(() => undefined)
}
console.log(failed ? `${failed} 项失败` : '检查点：全部通过')
process.exit(failed ? 1 : 0)
