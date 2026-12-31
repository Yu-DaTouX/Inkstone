import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  await runSnapshotTests(ok, await compile('src/main/snapshots.ts'))
})

export async function runSnapshotTests(ok, { snapshotBefore, snapshotAfter, captureSide, clearSnapshots, isWriteTool, writePathOf }) {
  const { mkdtemp, writeFile, rm, unlink, utimes } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')

  const dir = await mkdtemp(join(tmpdir(), 'yan-snap-'))
  try {
    ok(isWriteTool('write') && isWriteTool('edit') && isWriteTool('apply_patch'), '写入类工具被识别')
    ok(!isWriteTool('read') && !isWriteTool('bash'), '读取/命令类不是写入工具')
    ok(writePathOf({ path: 'a.ts' }) === 'a.ts', '从 path 取路径')
    ok(writePathOf({ file_path: 'b.ts' }) === 'b.ts', '兼容 file_path 字段')
    ok(writePathOf({ command: 'ls' }) === undefined, '没有路径的工具返回 undefined')

    const target = join(dir, 'mod.txt')
    await writeFile(target, 'line1\nline2\nline3\n', 'utf8')
    snapshotBefore('c1', target)
    await writeFile(target, 'line1\nline2 changed\nline3\nline4\n', 'utf8')
    const mod = snapshotAfter('c1')
    ok(!!mod, '拿到差异对象')
    ok(mod.status === 'modified', `识别为修改（实际 ${mod.status}）`)
    ok(mod.added === 2 && mod.removed === 1, `增删行数正确（+${mod.added} -${mod.removed}）`)
    ok(mod.patch.includes('- line2') && mod.patch.includes('+ line2 changed'), 'patch 里有对应的 -/+ 行')
    ok(mod.before.hash && mod.after.hash && mod.before.hash !== mod.after.hash, '前后哈希不同')
    ok(mod.before.content === undefined && mod.after.content === undefined, '内容全文不往外传')

    ok(!('bytes' in JSON.parse(JSON.stringify(mod.before))) && !('bytes' in JSON.parse(JSON.stringify(mod.after))), '原始内容不往外传')
    const sides = []
    for (const id of ['p1', 'p2']) snapshotBefore(id, target)
    await writeFile(target, 'both\n', 'utf8')
    for (const id of ['p1', 'p2']) snapshotAfter(id, (written) => sides.push(written))
    ok(sides.length === 2 && sides[0].group === sides[1].group && sides[0].before.bytes.toString() === 'line1\nline2 changed\nline3\nline4\n' && sides[1].after.bytes.toString() === 'both\n', '同一个文件同时开始的几次写归到一组')

    const caught = []
    const keep = (written) => caught.push(written.before.late === true)
    const raced = join(dir, 'raced.txt')
    await writeFile(raced, '写到一半', 'utf8')
    snapshotBefore('late', raced)
    await writeFile(raced, '写到一半，写完了', 'utf8')
    snapshotAfter('late', keep)
    snapshotBefore('next', raced)
    await writeFile(raced, '紧接着又写', 'utf8')
    snapshotAfter('next', keep)
    await utimes(raced, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000))
    snapshotBefore('calm', raced)
    snapshotAfter('calm', keep)
    await writeFile(raced, '用户刚存的', 'utf8')
    snapshotBefore('mine', raced, raced, Date.now() + 50)
    snapshotAfter('mine', keep)
    ok(caught.join() === 'true,false,false,false', '文件刚被改过、又接不上一次写，说明读晚了；在这条回复之前改的不算', caught.join())

    const fresh = join(dir, 'new.txt')
    snapshotBefore('c2', fresh)
    await writeFile(fresh, 'hello\nworld\n', 'utf8')
    const created = snapshotAfter('c2')
    ok(created.status === 'created', '新建文件识别为 created')
    ok(created.added === 2 && created.removed === 0, `新建时全是新增（+${created.added}）`)
    ok(created.before.exists === false && created.after.exists === true, '前后存在性正确')

    const gone = join(dir, 'gone.txt')
    await writeFile(gone, 'a\nb\n', 'utf8')
    snapshotBefore('c3', gone)
    await unlink(gone)
    const deleted = snapshotAfter('c3')
    ok(deleted.status === 'deleted', '删除文件识别为 deleted')
    ok(deleted.removed === 2 && deleted.added === 0, `删除时全是删除（-${deleted.removed}）`)

    const same = join(dir, 'same.txt')
    await writeFile(same, 'same\n', 'utf8')
    snapshotBefore('c4', same)
    const unchanged = snapshotAfter('c4')
    ok(unchanged.status === 'unchanged', '内容没变时如实标 unchanged')
    ok(unchanged.added === 0 && unchanged.removed === 0, 'unchanged 时增删都是 0')

    snapshotBefore('c4b', join(dir, 'never-written.txt'))
    const blocked = snapshotAfter('c4b')
    ok(blocked.status === 'unchanged', `写入被拦、前后都不存在时标 unchanged（实际 ${blocked.status}）`)
    ok(blocked.added === 0 && blocked.removed === 0, '前后都不存在时增删都是 0')

    const big = join(dir, 'big.txt')
    await writeFile(big, 'x'.repeat(3 * 1024 * 1024), 'utf8')
    const side = captureSide(big)
    ok(side.exists && side.tooLarge === true, '超过 2MB 标记 tooLarge')
    ok(side.content === undefined, '大文件不读内容进内存')
    snapshotBefore('c5', big)
    const bigDiff = snapshotAfter('c5')
    ok(bigDiff.status === 'unknown', '大文件拿不到内容时标 unknown（不假装没变化）')
    ok(bigDiff.patch === '', '大文件不给逐行 patch')

    ok(snapshotAfter('never') === null, '没有前置快照时返回 null（如实退化）')

    clearSnapshots()
    ok(snapshotAfter('c4') === null, 'clearSnapshots 之后查不到')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
