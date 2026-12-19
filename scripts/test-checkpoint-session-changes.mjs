import './lib/test-isolate.mjs'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, access, link, stat, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from '../node_modules/esbuild/lib/main.js'

const data = await mkdtemp(join(tmpdir(), 'yan-cps-data-'))
const proj = await mkdtemp(join(tmpdir(), 'yan-cps-proj-'))
process.env.YAN_DATA_DIR = data

let failed = 0
const ok = (cond, name, extra = '') => {
  if (!cond) failed += 1
  console.log(`${cond ? '✓' : '✗'} ${name}${extra ? `  ${extra}` : ''}`)
}
const exists = (p) => access(p).then(() => true, () => false)

await build({ entryPoints: ['src/main/checkpoints.ts'], outfile: 'out/test/checkpoints-session.mjs', bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' })
const cp = await import(pathToFileURL(resolve('out/test/checkpoints-session.mjs')).href)

try {
  await writeFile(join(proj, 'keep.txt'), 'K1\n')
  await writeFile(join(proj, 'edit.txt'), 'E1\nE2\n')
  await writeFile(join(proj, 'gone.txt'), 'G1\n')
  await mkdir(join(proj, 'sub'))
  await writeFile(join(proj, 'sub', 'deep.txt'), 'D1\n')

  const none = await cp.listSessionChanges(proj, 'sess-a')
  ok(none.ok && none.since === null && none.files.length === 0, '没有存档的会话：since 为空，不列文件')

  ok(!!(await cp.captureCheckpoint(proj, 'sess-a', '第一轮')), '第一轮前存档')
  ok(!!(await cp.captureCheckpoint(proj, 'sess-b', '相同存档')), '同一项目另一个会话的首份存档内容相同')
  await writeFile(join(proj, 'edit.txt'), 'E1\nE2 changed\nE3\n')
  await rm(join(proj, 'gone.txt'))
  await writeFile(join(proj, 'new.txt'), 'N1\n')
  ok(!!(await cp.captureCheckpoint(proj, 'sess-a', '第二轮')), '第二轮前存档')
  await writeFile(join(proj, 'sub', 'deep.txt'), 'D2\n')
  await writeFile(join(proj, 'sub', 'b[1].txt'), 'glob\n')
  const recordsBefore = (await cp.listCheckpoints(proj, 'sess-a')).length

  const listed = await cp.listSessionChanges(proj, 'sess-a')
  const byPath = new Map(listed.files.map((file) => [file.path, file]))
  ok(listed.ok && typeof listed.since === 'number', '列出改动：基线是第一轮的存档时间')
  ok(byPath.get('edit.txt')?.status === 'M' && byPath.get('edit.txt')?.added === 2 && byPath.get('edit.txt')?.removed === 1, '跨两轮的修改合并成一处，带增删行数', JSON.stringify(byPath.get('edit.txt')))
  ok(byPath.get('gone.txt')?.status === 'D', '删除的文件标为 D')
  ok(byPath.get('new.txt')?.status === 'A', '会话里新建的文件标为 A')
  ok(byPath.get('sub/deep.txt')?.status === 'M', '最后一轮后的改动也算进去（对比的是现在的文件）')
  ok(!byPath.has('keep.txt'), '没动过的文件不列出')
  ok(listed.total === listed.files.length && listed.total === 5, '合计 5 个文件', String(listed.total))
  ok((await cp.listCheckpoints(proj, 'sess-a')).length === recordsBefore, '列出改动不新增存档记录')
  ok((await cp.listSessionChanges(proj, 'sess-other')).since === null, '别的会话没有自己的存档时不借用')

  const version = (path) => byPath.get(path)?.version
  const revert = (path) => cp.revertSessionFile(proj, 'sess-a', path, version(path))
  const diff = await cp.sessionFileDiff(proj, 'sess-a', 'edit.txt', version('edit.txt'))
  ok(diff.ok && diff.patch.includes('-E2') && diff.patch.includes('+E2 changed') && diff.patch.includes('+E3'), '单个文件的 diff 对比会话开始前')
  const globDiff = await cp.sessionFileDiff(proj, 'sess-a', 'sub/b[1].txt', version('sub/b[1].txt'))
  ok(globDiff.ok && globDiff.patch.includes('+glob') && !globDiff.patch.includes('deep.txt'), '文件名里的方括号按字面匹配')
  ok(!(await cp.sessionFileDiff(proj, 'sess-a', '../outside.txt')).ok, '越出项目的路径被拒绝')
  ok(!(await cp.sessionFileDiff(proj, 'sess-a', join(proj, 'edit.txt'))).ok, '绝对路径被拒绝')

  ok(!(await cp.revertSessionFile(proj, 'sess-a', 'new.txt')).ok, '缺少展示时的版本不能撤销')
  ok(!(await cp.revertSessionFile(proj, 'sess-b', 'new.txt', version('new.txt'))).ok, '相同首份快照、相同文件内容也不能跨会话确认')
  ok(!(await cp.revertSessionFile(proj, 'sess-a', 'new.txt', version('sub/b[1].txt'))).ok, '确认只对指定路径有效')
  ok(!(await cp.revertSessionFile(proj, 'sess-a', 'new.txt', version('new.txt'), () => false)).ok, '排队期间活动会话变化，拒绝执行')
  const indexPath = join(data, 'checkpoints', (await readdir(join(data, 'checkpoints')))[0], 'index.json')
  const initial = await readFile(indexPath, 'utf8')
  const records = JSON.parse(initial)
  records.records[0].id += '-rotated'
  await writeFile(indexPath, JSON.stringify(records))
  ok(!(await revert('new.txt')).ok && (await exists(join(proj, 'new.txt'))), '同会话基线记录替换，即使树未变也须重新确认')
  await writeFile(indexPath, initial)

  const editPath = join(proj, 'edit.txt')
  const oldTime = (await stat(editPath)).mtime
  await writeFile(editPath, 'E1\nE2 changed\nE4\n')
  await utimes(editPath, oldTime, oldTime)
  ok(!(await revert('edit.txt')).ok && (await readFile(editPath, 'utf8')) === 'E1\nE2 changed\nE4\n', '预览后同长度改写并还原时间戳，不覆盖')
  await writeFile(editPath, 'E1\nE2 changed\nE3\n')
  await writeFile(join(proj, 'new.txt'), 'N2\n')
  ok(!(await revert('new.txt')).ok && (await readFile(join(proj, 'new.txt'), 'utf8')) === 'N2\n', '新文件确认后又保存，不删除')
  await writeFile(join(proj, 'new.txt'), 'N1\n')
  await writeFile(join(proj, 'gone.txt'), 'external\n')
  ok(!(await revert('gone.txt')).ok && (await readFile(join(proj, 'gone.txt'), 'utf8')) === 'external\n', '预览删除后外部重建，不覆盖')
  await rm(join(proj, 'gone.txt'))
  await mkdir(join(proj, 'gone.txt'))
  ok(!(await revert('gone.txt')).ok && (await stat(join(proj, 'gone.txt'))).isDirectory(), '确认后变成目录，不覆盖')
  await rm(join(proj, 'gone.txt'), { recursive: true })

  const editBack = await revert('edit.txt')
  ok(editBack.ok && (await readFile(join(proj, 'edit.txt'), 'utf8')) === 'E1\nE2\n', '撤销修改：回到会话开始前的内容')
  const goneBack = await revert('gone.txt')
  ok(goneBack.ok && (await readFile(join(proj, 'gone.txt'), 'utf8')) === 'G1\n', '撤销删除：文件回来了')
  const newBack = await revert('new.txt')
  ok(newBack.ok && !(await exists(join(proj, 'new.txt'))), '撤销新建：文件被删掉')
  ok((await readFile(join(proj, 'sub', 'deep.txt'), 'utf8')) === 'D2\n' && (await exists(join(proj, 'sub', 'b[1].txt'))), '撤销一个文件不影响其他文件')
  const again = await revert('edit.txt')
  ok(!again.ok, '已经一样的文件再撤销会说明原因')
  ok(!(await cp.revertSessionFile(proj, 'sess-a', 'keep.txt')).ok && (await readFile(join(proj, 'keep.txt'), 'utf8')) === 'K1\n', '不在改动列表里的文件不碰')
  ok(!(await cp.revertSessionFile(proj, 'sess-a', '../x')).ok, '撤销也拒绝越出项目的路径')

  const after = await cp.listSessionChanges(proj, 'sess-a')
  ok(after.files.map((file) => file.path).sort().join(',') === 'sub/b[1].txt,sub/deep.txt', '撤销后列表只剩没撤的文件', after.files.map((file) => file.path).join(','))
  ok((await cp.listCheckpoints(proj, 'sess-a')).length === recordsBefore, '撤销单个文件不写存档记录')

  await rm(join(proj, 'sub'), { recursive: true })
  await rm(join(proj, 'keep.txt'))
  const wiped = await cp.listSessionChanges(proj, 'sess-a')
  ok(wiped.files.some((file) => file.path === 'sub/deep.txt' && file.status === 'D') && wiped.files.some((file) => file.path === 'keep.txt'), '大面积删除也逐个列出')
  const deleted = wiped.files.find((file) => file.path === 'sub/deep.txt')
  ok(!(await cp.sessionFileDiff(proj, 'sess-a', 'sub/deep.txt', version('sub/deep.txt'))).ok, '索引更新后不把另一版本的补丁放进原列表')
  ok((await cp.revertSessionFile(proj, 'sess-a', 'sub/deep.txt', deleted?.version)).ok && (await readFile(join(proj, 'sub', 'deep.txt'), 'utf8')) === 'D1\n', '被删掉的子目录里的文件可以单独撤回')
  ok((await readdir(proj)).includes('sub'), '撤回时重建父目录')

  const big = Buffer.alloc(21 * 1024 * 1024, 0xa5)
  const grow = join(proj, 'grow.bin')
  const shrink = join(proj, 'z-shrink.bin')
  await writeFile(grow, 'old')
  await writeFile(shrink, big)
  for (let i = 0; i < 21; i++) await link(shrink, join(proj, 'a-' + i + '.bin'))
  await writeFile(join(proj, '.gitignore'), 'omitted.txt\n')
  await writeFile(join(proj, 'omitted.txt'), 'not new')
  const base = await cp.captureCheckpoint(proj, 'limits', '超过 20 个大文件')
  const stored = JSON.parse(await readFile(indexPath, 'utf8'))
  const record = stored.records.find((r) => r.id === base.id)
  ok(record.oversized.length === 20 && !record.oversized.includes('z-shrink.bin'), '反向用例在展示列表截断点之外')
  await rm(grow)
  const removed = (await cp.listSessionChanges(proj, 'limits')).files.find((file) => file.path === 'grow.bin')
  ok(removed?.status === 'D', '确实缺失时允许预览恢复')
  await writeFile(grow, big)
  ok(!(await cp.revertSessionFile(proj, 'limits', 'grow.bin', removed?.version)).ok && (await readFile(grow)).equals(big), '确认后重建为超限文件，拒绝覆盖且原始字节不变')
  await rm(shrink)
  await writeFile(shrink, 'short')
  await rm(join(proj, '.gitignore'))
  await writeFile(join(proj, 'real-new.txt'), 'new')
  const changes = await cp.listSessionChanges(proj, 'limits')
  const visible = new Map(changes.files.map((file) => [file.path, file]))
  ok(changes.ok && !visible.has('grow.bin') && !visible.has('z-shrink.bin'), '双向越过 20 MiB 不误列为已删除或新增')
  ok(!visible.has('omitted.txt') && visible.get('real-new.txt')?.status === 'A', '忽略规则变化不误判新建，普通新文件仍可撤销')
  ok(!(await cp.revertSessionFile(proj, 'limits', 'grow.bin', removed?.version)).ok && (await readFile(grow)).equals(big), '当前未存档，即使影子索引仍显示删除也不覆盖')
  ok(!(await cp.revertSessionFile(proj, 'limits', 'z-shrink.bin', visible.get('real-new.txt')?.version)).ok && (await readFile(shrink, 'utf8')) === 'short', '基线未存档，拒绝删除缩小后的文件')
  ok(!(await cp.restoreCheckpoint(proj, base.id, 'limits')).ok && (await readFile(shrink, 'utf8')) === 'short', '整个检查点回退也不删除基线未存档的文件')
  delete record.unarchived
  await writeFile(indexPath, JSON.stringify(stored))
  const legacy = await cp.listSessionChanges(proj, 'limits')
  ok(legacy.ok && !legacy.files.some((file) => file.status === 'A'), '旧记录只有截断列表，不能证明新增时不提供删除操作')
  ok(!(await cp.revertSessionFile(proj, 'limits', 'real-new.txt', visible.get('real-new.txt')?.version)).ok && await exists(join(proj, 'real-new.txt')), '缺少完整路径记录时已有确认也失效')
} finally {
  await rm(proj, { recursive: true, force: true })
  await rm(data, { recursive: true, force: true })
}

if (failed) {
  console.error(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
