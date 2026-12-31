import './lib/test-isolate.mjs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

const put = (path, text) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

await runSuite(import.meta.url, async (ok, compile) => {
  const entry = "export * from './src/main/data-backup.ts'; export * from './src/main/data-restore.ts'; export * from './src/main/restore-incomplete.ts'"
  const m = await compile(null, { stdin: { contents: entry, resolveDir: process.cwd() } })
  const root = mkdtempSync(join(tmpdir(), 'inkstone-restore-incomplete-'))
  try {
    const sessions = join(root, 'src', 'sessions')
    const yan = join(root, 'src', 'yan')
    const out = join(root, 'out')
    const registry = join(root, 'incomplete-restores.json')
    const damaged = join(root, 'damaged.json')
    for (const raw of ['[]', '{"entries":false}', '{"entries":[null]}']) {
      put(damaged, raw)
      const refused = await m.registerIncompleteRestore(damaged, out).then(() => false, () => true)
      ok(refused && readFileSync(damaged, 'utf8') === raw, '恢复清单结构错误时拒绝用空表覆盖')
    }
    mkdirSync(out)
    put(join(sessions, 'p', 'a.jsonl'), '{"type":"session","id":"a"}\n')
    put(join(yan, 'desktop.json'), '{broken json')
    const bad = await m.createDataBackup(out, sessions, yan)
    const hooks = { started: (path) => m.registerIncompleteRestore(registry, path), finished: (path) => m.forgetIncompleteRestore(registry, path) }

    const failure = await m.restoreDataBackup(bad.path, out, [], hooks).then(() => null, (error) => error)
    ok(failure instanceof Error && /Incomplete restore retained: /.test(failure.message), '恢复中途失败时仍报告保留了未完成目录', String(failure))
    const dir = failure.message.split('Incomplete restore retained: ')[1].trim()
    const marker = JSON.parse(readFileSync(join(dir, 'restore-incomplete.json'), 'utf8'))
    ok(marker.format === 'inkstone-restore-incomplete' && marker.source === bad.path && typeof marker.error === 'string' && marker.error.length > 0, '失败目录里有明确的不完整标记，写明来源和原因', JSON.stringify(marker))
    ok(!existsSync(join(dir, 'restored.json')), '失败目录没有完成标记 restored.json')
    const listed = await m.listIncompleteRestores(registry)
    ok(listed.length === 1 && listed[0].path === dir && listed[0].error === marker.error, '失败的目录登记到未完成清单，下次进入设置页可以列出')

    {
      const read = fs.readFile
      fs.readFile = async (path, ...args) => {
        if (path === join(dir, 'restore-incomplete.json')) throw Object.assign(new Error('temporary fault'), { code: 'EIO' })
        return read(path, ...args)
      }
      syncBuiltinESMExports()
      try {
        await m.listIncompleteRestores(registry).catch(() => undefined)
      } finally {
        fs.readFile = read
        syncBuiltinESMExports()
      }
      const retried = await m.listIncompleteRestores(registry)
      ok(retried.some(item => item.path === dir && item.error === marker.error),
        '失败标记短暂不可读不能永久移除登记；重试仍能定位原失败目录', JSON.stringify({ count: retried.length }))
    }

    let good2
    const fine = mkdtempSync(join(tmpdir(), 'inkstone-restore-fine-src-'))
    try {
      const goodYan = join(fine, 'yan')
      put(join(fine, 'sessions', 'p', 'a.jsonl'), '{"type":"session","id":"a"}\n')
      put(join(goodYan, 'desktop.json'), '{"theme":"dark"}')
      const good = await m.createDataBackup(out, join(fine, 'sessions'), goodYan)
      good2 = good
      const restored = await m.restoreDataBackup(good.path, out, [], hooks)
      ok(existsSync(join(restored.path, 'restored.json')) && !existsSync(join(restored.path, 'restore-incomplete.json')), '成功的恢复没有不完整标记，写了完成标记')
      ok((await m.listIncompleteRestores(registry)).length === 1, '成功的恢复不进未完成清单，也不影响已有记录')
    } finally {
      rmSync(fine, { recursive: true, force: true })
    }

    const write = fs.writeFile
    const origOpen = fs.open
    let interrupted
    let markerDuringWrite = false
    fs.open = async (path, ...rest) => {
      if (!String(path).includes('restored.json.')) return origOpen(path, ...rest)
      interrupted = dirname(path)
      markerDuringWrite = existsSync(join(interrupted, 'restore-incomplete.json'))
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    }
    syncBuiltinESMExports()
    try {
      const failure = await m.restoreDataBackup(good2.path, out, [], hooks).then(() => null, error => error)
      ok(interrupted && failure?.message.includes('disk full') && failure.message.includes(interrupted), '完成记录写满磁盘时报告失败及保留目录')
      ok(markerDuringWrite, '写完成记录时仍有未完成标记，中断后目录仍可定位')
      ok(!existsSync(join(interrupted, 'restored.json')), '完成记录写入前失败不留下成功标记')
      const entries = await m.listIncompleteRestores(registry)
      ok(entries.some(item => item.path === interrupted && item.error === 'disk full'), '捕获完成记录写入错误后，未完成清单可定位失败目录')
      await m.forgetIncompleteRestore(registry, interrupted)
    } finally {
      fs.open = origOpen
      syncBuiltinESMExports()
    }

    {
      // 同一磁盘故障延续到补写 error：恢复过程中写下的开始标记是唯一可靠的失败线索。
      const open = fs.open
      let faultDir
      fs.writeFile = async (path, content, options) => {
        if (!String(path).endsWith('restored.json')) return write(path, content, options)
        faultDir = dirname(path)
        await write(path, content, { ...options, flush: false })
        throw Object.assign(new Error('flush failed'), { code: 'EIO' })
      }
      fs.open = async (path, ...args) => {
        if (faultDir && String(path).startsWith(join(faultDir, 'restore-incomplete.json.'))) {
          throw Object.assign(new Error('volume still offline'), { code: 'EIO' })
        }
        return open(path, ...args)
      }
      syncBuiltinESMExports()
      let rejected
      try {
        rejected = await m.restoreDataBackup(good2.path, out, [], hooks).then(() => false, () => true)
      } finally {
        fs.writeFile = write
        fs.open = open
        syncBuiltinESMExports()
      }
      const entries = await m.listIncompleteRestores(registry)
      // 改为先同步临时文件再发布时，最终路径上不会再有这次直接写入。
      ok(faultDir ? rejected && entries.some(item => item.path === faultDir) : !rejected,
        '完成记录刷盘与补写失败原因连续失败，仍应能找到失败目录',
        JSON.stringify({ rejected, marker: faultDir && existsSync(join(faultDir, 'restore-incomplete.json')) }))
      if (faultDir) await m.forgetIncompleteRestore(registry, faultDir)
    }

    {
      // 临时文件发布方案下：临时文件 sync 失败且补写 error 也失败时，不留下 restored.json 且开始标记仍保留失败目录
      const open = fs.open
      let tempFaultDir
      fs.open = async (path, ...args) => {
        if (String(path).includes('restored.json.')) {
          tempFaultDir = dirname(path)
          const handle = await open(path, ...args)
          const realSync = handle.sync.bind(handle)
          handle.sync = async () => {
            await realSync().catch(() => undefined)
            throw Object.assign(new Error('temp sync failed'), { code: 'EIO' })
          }
          return handle
        }
        if (tempFaultDir && String(path).startsWith(join(tempFaultDir, 'restore-incomplete.json.'))) {
          throw Object.assign(new Error('volume still offline'), { code: 'EIO' })
        }
        return open(path, ...args)
      }
      syncBuiltinESMExports()
      let rejected
      try {
        rejected = await m.restoreDataBackup(good2.path, out, [], hooks).then(() => false, () => true)
      } finally {
        fs.open = open
        syncBuiltinESMExports()
      }
      const entries = await m.listIncompleteRestores(registry)
      ok(rejected && tempFaultDir && !existsSync(join(tempFaultDir, 'restored.json')) && entries.some(item => item.path === tempFaultDir),
        '临时完成记录 sync 与补写错误标记连续失败时，不发布 restored.json 且清单仍可定位失败目录',
        JSON.stringify({ rejected, hasRestored: tempFaultDir && existsSync(join(tempFaultDir, 'restored.json')), entries }))
      if (tempFaultDir) await m.forgetIncompleteRestore(registry, tempFaultDir)
    }

    const warnings = []
    const flaky = await m.restoreDataBackup(good2.path, out, [], { started: async () => { throw new Error('登记表写不进去') }, finished: async () => { throw new Error('清单更新失败') }, warn: (message) => warnings.push(message) })
    ok(existsSync(join(flaky.path, 'restored.json')) && !existsSync(join(flaky.path, 'restore-incomplete.json')), '登记或收尾钩子失败不会让恢复失败，也不会把已完成的恢复标成未完成')
    ok(warnings.length === 2 && /started/.test(warnings[0]) && /finished/.test(warnings[1]), '钩子失败只记录警告', JSON.stringify(warnings))

    const running = join(out, 'Inkstone-restored-running')
    mkdirSync(running)
    await m.writeIncompleteMarker(running, { source: bad.path, startedAt: new Date().toISOString() })
    await m.registerIncompleteRestore(registry, running)
    const runningTrash = []
    ok(!(await m.listIncompleteRestores(registry)).some((item) => item.path === running), '恢复还在进行的目录不列为未完成')
    ok(!(await m.trashIncompleteRestore(registry, running, async (path) => { runningTrash.push(path) })) && runningTrash.length === 0 && existsSync(running), '恢复还在进行的目录不能移到回收站')
    await m.writeIncompleteMarker(running, { source: bad.path, startedAt: new Date().toISOString(), error: '模拟失败' })
    ok((await m.listIncompleteRestores(registry)).some((item) => item.path === running && item.error === '模拟失败'), '恢复失败后立即列为未完成')
    await m.clearIncompleteMarker(running)
    await m.listIncompleteRestores(registry)

    const crashed = join(out, 'Inkstone-restored-crash')
    mkdirSync(crashed)
    writeFileSync(join(crashed, 'restore-incomplete.json'), JSON.stringify({ format: 'inkstone-restore-incomplete', version: 1, source: bad.path, startedAt: new Date().toISOString() }))
    await m.registerIncompleteRestore(registry, crashed)
    ok((await m.listIncompleteRestores(registry)).some((item) => item.path === crashed && item.error === undefined), '进程中途退出留下的目录（只有开始标记）同样会被列出')

    const trashed = []
    const trash = async (path) => { trashed.push(path); rmSync(path, { recursive: true, force: true }) }
    ok(!(await m.trashIncompleteRestore(registry, out, trash)) && trashed.length === 0, '不在清单里的目录不会被移到回收站（哪怕是上一级）')
    ok(!(await m.trashIncompleteRestore(registry, join(dir, 'pi-agent'), trash)) && trashed.length === 0, '清单目录的子目录也不处理')
    ok(await m.trashIncompleteRestore(registry, dir, trash) && trashed.join() === dir && !existsSync(dir), '用户确认后把未完成目录交给回收站函数')
    ok((await m.listIncompleteRestores(registry)).map((item) => item.path).join() === crashed, '处理过的目录从清单里去掉，其余保留')
    ok(existsSync(bad.path), '备份本身不受影响')

    await m.clearIncompleteMarker(crashed)
    ok(!(await m.trashIncompleteRestore(registry, crashed, trash)) && existsSync(crashed), '标记已清除（已不是未完成）的目录拒绝处理')
    ok((await m.listIncompleteRestores(registry)).length === 0, '没有标记的目录从清单里剔除')

    // 写完 restored.json 后强杀、未来得及清 restore-incomplete.json：双标记并存时应视为已完成，不列入未完成且禁止移入回收站
    const bothComplete = join(out, 'Inkstone-restored-both-complete')
    mkdirSync(bothComplete)
    writeFileSync(join(bothComplete, 'restore-incomplete.json'), JSON.stringify({ format: 'inkstone-restore-incomplete', version: 1, source: bad.path, startedAt: new Date().toISOString() }))
    writeFileSync(join(bothComplete, 'restored.json'), JSON.stringify({ format: 'inkstone-restored', version: 1, mode: 'preview', source: bad.path, restoredAt: new Date().toISOString() }))
    await m.registerIncompleteRestore(registry, bothComplete)
    {
      const read = fs.readFile
      let offered = false
      fs.readFile = async (path, ...args) => {
        if (path === join(bothComplete, 'restored.json')) throw Object.assign(new Error('temporary read failure'), { code: 'EIO' })
        return read(path, ...args)
      }
      syncBuiltinESMExports()
      try {
        await m.listIncompleteRestores(registry).catch(() => undefined)
        await m.trashIncompleteRestore(registry, bothComplete, async () => { offered = true }).catch(() => undefined)
      } finally {
        fs.readFile = read
        syncBuiltinESMExports()
      }
      const retained = JSON.parse(readFileSync(registry, 'utf8')).entries.some(item => item.path === bothComplete)
      ok(!offered && retained, '完成记录暂不可读时保留登记，不能把已完成目录交给回收站', JSON.stringify({ offered, retained }))
    }
    ok(!(await m.trashIncompleteRestore(registry, bothComplete, trash)) && existsSync(bothComplete), '双标记并存且 restored.json 完整时拒绝移入回收站')
    ok((await m.listIncompleteRestores(registry)).length === 0 && !existsSync(join(bothComplete, 'restore-incomplete.json')), '双标记并存且 restored.json 完整时不列为未完成，并顺带清掉残留未完成标记')

    // 若 restored.json 写了一半损坏、同时留着 restore-incomplete.json：仍视为未完成
    const halfWritten = join(out, 'Inkstone-restored-half')
    mkdirSync(halfWritten)
    writeFileSync(join(halfWritten, 'restore-incomplete.json'), JSON.stringify({ format: 'inkstone-restore-incomplete', version: 1, source: bad.path, startedAt: new Date().toISOString() }))
    writeFileSync(join(halfWritten, 'restored.json'), '{"format":"inkstone-restored"')
    await m.registerIncompleteRestore(registry, halfWritten)
    ok((await m.listIncompleteRestores(registry)).some((item) => item.path === halfWritten), 'restored.json 残缺且仍有未完成标记时仍识别为未完成')
    await m.forgetIncompleteRestore(registry, halfWritten)

    // restored.json 临时文件写完但 sync 报错：恢复函数已报告失败并写入 error，列清单时必须保留未完成记录而不删掉失败标记
    {
      const open = fs.open
      let flushDir
      fs.open = async (path, ...args) => {
        const handle = await open(path, ...args)
        if (!String(path).includes('restored.json.')) return handle
        flushDir = dirname(path)
        handle.sync = async () => { throw Object.assign(new Error('flush failed'), { code: 'EIO' }) }
        return handle
      }
      syncBuiltinESMExports()
      try {
        const failed = await m.restoreDataBackup(good2.path, out, [], hooks).then(() => false, () => true)
        ok(failed && flushDir && !existsSync(join(flushDir, 'restored.json')) && existsSync(join(flushDir, 'restore-incomplete.json')), 'restored.json 刷盘失败时恢复报错、不发布完成标记并保留未完成标记')
      } finally {
        fs.open = open
        syncBuiltinESMExports()
      }
      const listedAfterFlush = await m.listIncompleteRestores(registry)
      ok(listedAfterFlush.some((item) => item.path === flushDir && item.error === 'flush failed') && existsSync(join(flushDir, 'restore-incomplete.json')), 'flush 报错的失败目录在列清单时仍被列为未完成，且不删掉失败标记', JSON.stringify(listedAfterFlush))
      await m.forgetIncompleteRestore(registry, flushDir)
    }

    rmSync(dir, { recursive: true, force: true })
    await m.registerIncompleteRestore(registry, join(out, 'gone-dir'))
    ok((await m.listIncompleteRestores(registry)).length === 0, '已被手动删除的目录自动从清单剔除')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
