import './lib/test-isolate.mjs'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, access } from 'node:fs/promises'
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

  const diff = await cp.sessionFileDiff(proj, 'sess-a', 'edit.txt')
  ok(diff.ok && diff.patch.includes('-E2') && diff.patch.includes('+E2 changed') && diff.patch.includes('+E3'), '单个文件的 diff 对比会话开始前')
  const globDiff = await cp.sessionFileDiff(proj, 'sess-a', 'sub/b[1].txt')
  ok(globDiff.ok && globDiff.patch.includes('+glob') && !globDiff.patch.includes('deep.txt'), '文件名里的方括号按字面匹配')
  ok(!(await cp.sessionFileDiff(proj, 'sess-a', '../outside.txt')).ok, '越出项目的路径被拒绝')
  ok(!(await cp.sessionFileDiff(proj, 'sess-a', join(proj, 'edit.txt'))).ok, '绝对路径被拒绝')

  const editBack = await cp.revertSessionFile(proj, 'sess-a', 'edit.txt')
  ok(editBack.ok && (await readFile(join(proj, 'edit.txt'), 'utf8')) === 'E1\nE2\n', '撤销修改：回到会话开始前的内容')
  const goneBack = await cp.revertSessionFile(proj, 'sess-a', 'gone.txt')
  ok(goneBack.ok && (await readFile(join(proj, 'gone.txt'), 'utf8')) === 'G1\n', '撤销删除：文件回来了')
  const newBack = await cp.revertSessionFile(proj, 'sess-a', 'new.txt')
  ok(newBack.ok && !(await exists(join(proj, 'new.txt'))), '撤销新建：文件被删掉')
  ok((await readFile(join(proj, 'sub', 'deep.txt'), 'utf8')) === 'D2\n' && (await exists(join(proj, 'sub', 'b[1].txt'))), '撤销一个文件不影响其他文件')
  const again = await cp.revertSessionFile(proj, 'sess-a', 'edit.txt')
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
  ok((await cp.revertSessionFile(proj, 'sess-a', 'sub/deep.txt')).ok && (await readFile(join(proj, 'sub', 'deep.txt'), 'utf8')) === 'D1\n', '被删掉的子目录里的文件可以单独撤回')
  ok((await readdir(proj)).includes('sub'), '撤回时重建父目录')
} finally {
  await rm(proj, { recursive: true, force: true })
  await rm(data, { recursive: true, force: true })
}

if (failed) {
  console.error(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
