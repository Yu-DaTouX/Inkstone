import './lib/test-isolate.mjs'
import { existsSync, mkdirSync, readdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const root = mkdtempSync(join(tmpdir(), 'inkstone-old-copy-'))
  const saved = { ...process.env }
  try {
    const home = join(root, 'home')
    const appdata = join(root, 'appdata')
    const from = join(home, '.inkstone')
    const target1 = join(root, 'target-1')
    const target2 = join(root, 'target-2')
    mkdirSync(join(from, 'yan'), { recursive: true })
    mkdirSync(join(appdata, 'yan-desktop'), { recursive: true })
    writeFileSync(join(from, 'note.txt'), 'old data')
    writeFileSync(join(from, 'yan', 'desktop.json'), JSON.stringify({ cwd: from }))
    writeFileSync(join(from, 'more.txt'), 'x'.repeat(2048))
    for (const key of Object.keys(process.env)) if (/^(YAN|PI)_|^PORTABLE_EXECUTABLE_/.test(key)) delete process.env[key]
    process.env.APPDATA = appdata
    process.env.USERPROFILE = home
    process.env.HOME = home

    const move = await compile('src/main/storage-move.ts')

    ok(move.storageInfo().oldCopy === undefined, '迁移前没有旧数据副本可提示')
    ok((await move.scheduleStorageMove(target1)).ok, '预约第一次迁移')
    const result = await move.runPendingStorageMove()
    ok(result?.ok === true && !!result.leftover, '第一次迁移成功，旧数据作为迁移前备份保留', JSON.stringify(result))
    const info = move.storageInfo()
    ok(info.relocated && info.realDir === target1 && info.oldCopy === result.leftover, '迁移成功后设置页能拿到新位置与旧数据位置', JSON.stringify(info))
    ok(await move.storageSize(info.oldCopy) >= 8 + 2048, '旧数据大小可统计')

    const trashed = []
    const trash = async (path) => { trashed.push(path); rmSync(path, { recursive: true, force: true }) }
    for (const wrong of [info.realDir, target1, join(info.oldCopy, '..'), '', join(info.oldCopy, 'note.txt')]) {
      const refused = await move.trashOldStorageCopy(wrong, trash)
      ok(!refused.ok && trashed.length === 0 && existsSync(info.oldCopy), `拒绝处理旧数据以外的路径：${wrong || '（空）'}`)
    }
    ok(readFileSync(join(target1, 'note.txt'), 'utf8') === 'old data', '新位置的数据不受影响')

    const done = await move.trashOldStorageCopy(info.oldCopy, trash)
    ok(done.ok && trashed.join() === info.oldCopy && !existsSync(info.oldCopy), '用户确认后把旧数据交给回收站函数')
    ok(move.storageInfo().oldCopy === undefined && move.storageInfo().relocated, '处理后不再提示旧数据，新位置仍生效')

    // Second migration (multi-move supported!)
    ok((await move.scheduleStorageMove(target2)).ok, '已迁移目录支持二次迁移到新盘')
    const second = await move.runPendingStorageMove()
    ok(second?.ok === true && move.storageInfo().realDir === target2, '二次迁移成功并更新 data-root.json')

    const partial = join(root, 'Inkstone-restored-partial')
    mkdirSync(join(partial, 'pi-agent', 'sessions'), { recursive: true })
    const failed = join(partial, 'restore-incomplete.json')
    writeFileSync(failed, JSON.stringify({ format: 'inkstone-restore-incomplete', version: 1, error: 'disk full' }))
    const schedule = await move.scheduleStorageMove(partial)
    if (schedule.ok) move.cancelStorageMove()

    {
      const pending = join(appdata, 'yan-desktop', 'storage-move.json')
      const { default: fs } = await import('node:fs')
      const { syncBuiltinESMExports } = await import('node:module')
      const original = fs.readFileSync
      let reads = 0
      fs.readFileSync = (file, ...args) => {
        if (file === pending && ++reads === 2) throw Object.assign(new Error('synthetic EIO'), { code: 'EIO' })
        return original(file, ...args)
      }
      syncBuiltinESMExports()
      try {
        const retry = await compile('src/main/storage-move.ts', { logLevel: 'silent' })
        ok((await retry.scheduleStorageMove(join(root, 'retry-target'))).ok, '准备读取故障时的迁移预约')
        reads = 0
        const result = await retry.runPendingStorageMove().catch(() => undefined)
        ok(result?.ok || existsSync(pending), '预检成功后重读出错不能直接删除未执行的迁移预约')
        if (!result?.ok) retry.cancelStorageMove()
      } finally {
        fs.readFileSync = original
        syncBuiltinESMExports()
      }
    }
    // 模拟预约后、下次启动前才出现失败标记，执行阶段也需独立复核。
    rmSync(failed)
    const queued = await move.scheduleStorageMove(partial, { mode: 'attach' })
    writeFileSync(failed, JSON.stringify({ format: 'inkstone-restore-incomplete', version: 1, error: 'disk full' }))
    const ran = await move.runPendingStorageMove()
    const switched = move.storageInfo().realDir === partial
    ok(!schedule.ok && queued.ok && !ran?.ok && !switched, '预约和执行附加都不得启用未完成的恢复目录',
      JSON.stringify({ scheduled: schedule.ok, queued: queued.ok, applied: ran?.ok, switched }))

    ok(!move.hasPendingStorageMove(), '已执行的失败预约不在重启时重跑')
    const control = join(appdata, 'yan-desktop')
    writeFileSync(join(control, 'storage-move.json'), '{')
    ok(!move.hasPendingStorageMove() && !move.storageInfo().pendingTarget && readdirSync(control).some(n => n.startsWith('storage-move.json.corrupt-')), '坏预约旁置后正常启动和查看设置')

    // Attach existing directory (e.g. after OS reinstall)
    const preExisting = join(root, 'existing-drive-data')
    mkdirSync(join(preExisting, 'yan'), { recursive: true })
    writeFileSync(join(preExisting, 'yan', 'desktop.json'), JSON.stringify({ lang: 'zh-CN' }))
    ok((await move.scheduleStorageMove(preExisting)).ok, '选择已有 Inkstone 数据目录自动识别为 attach 模式')
    const attached = await move.runPendingStorageMove()
    ok(attached?.ok === true && attached.mode === 'attach' && move.storageInfo().realDir === preExisting, '关联已有数据目录成功生效')

    const restoredOk = join(root, 'Inkstone-restored-complete')
    mkdirSync(join(restoredOk, 'yan'), { recursive: true })
    writeFileSync(join(restoredOk, 'yan', 'desktop.json'), JSON.stringify({ lang: 'zh-CN' }))
    writeFileSync(join(restoredOk, 'restored.json'), JSON.stringify({ format: 'inkstone-restored', version: 1, mode: 'apply', restoredAt: new Date().toISOString() }))
    ok((await move.scheduleStorageMove(restoredOk, { mode: 'attach' })).ok, '正式恢复成功的目录仍允许预约附加')
    const restoredAttached = await move.runPendingStorageMove()
    ok(restoredAttached?.ok === true && move.storageInfo().realDir === restoredOk, '正式恢复成功的目录可以正常附加生效')
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
    Object.assign(process.env, saved)
    rmSync(root, { recursive: true, force: true })
  }
})
