import { runSuite } from './lib/test-suite.mjs'
import { existsSync } from 'node:fs'
import { chmod, lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withTestDir } from './lib/test-env.mjs'

// Model a >256 MiB session without allocating one in every unit-test run.
// Keep real file streams, atomic rename, permissions, and cross-chunk records.
const large = {
  name: 'large-rebase-session',
  setup(build) {
    build.onResolve({ filter: /^node:fs\/promises$/ }, ({ importer }) =>
      importer.endsWith('data-rebase.ts') ? { path: 'promises', namespace: 'large-rebase' } : undefined)
    build.onLoad({ filter: /.*/, namespace: 'large-rebase' }, () => ({
      loader: 'js',
      contents: `
        export * from 'node:fs/promises'
        import * as fs from 'node:fs/promises'
        let checks = 0
        export async function lstat(path, ...args) {
          if (path.endsWith('changing.jsonl') && ++checks === 2) await fs.appendFile(path, '{}\\n')
          const stat = await fs.lstat(path, ...args)
          if (path.endsWith('.jsonl')) stat.size += 256 * 1024 * 1024
          return stat
        }
        export async function readFile(path, ...args) {
          if (path.endsWith('.jsonl')) throw new Error('Whole session read')
          return fs.readFile(path, ...args)
        }
      `
    }))
    build.onLoad({ filter: /data-rebase\.ts$/ }, async ({ path }) => ({
      loader: 'ts',
      contents: (await readFile(path, 'utf8')).replace('MAX_SESSION_RECORD_BYTES = 64 *', 'MAX_SESSION_RECORD_BYTES = 1 *')
    }))
  }
}

await runSuite(import.meta.url, async (ok, compile) => {
  await withTestDir('inkstone-stream-rebase-', async (root) => {
    const entry = "export * from './src/main/data-rebase.ts'; export * from './src/main/data-backup.ts'; export * from './src/main/data-restore.ts'"
    const m = await compile(null, { stdin: { contents: entry, resolveDir: process.cwd() }, plugins: [large] })
    const old = join(root, 'old-yan')
    const sessions = join(root, 'sessions')
    const yan = join(root, 'yan')
    const file = join(sessions, 'chat.jsonl')
    const run = () => m.rebaseDataRoot({
      oldRoots: { yan: [old] }, newRoots: { yan, sessions, piAgent: join(root, 'pi') }, checkInterruptedSessionTail: true
    })
    await mkdir(sessions)
    const pathRecord = (base) => JSON.stringify({ attachment: { path: join(base, 'attachments', '砚.png') } })
    const body = (base) => {
      const prefix = '\uFEFF' + pathRecord(base) + '\r\n\n{ "text": "'
      const split = 'x'.repeat(256 * 1024 - Buffer.byteLength(prefix) - 1)
      return prefix + split + '跨块😀' + 'y'.repeat(512 * 1024) + '" }\n{not valid: old-yan}\r\n  \n' + pathRecord(base)
    }
    const raw = body(old)
    const expected = raw.replaceAll(pathRecord(old), pathRecord(yan))
    await writeFile(file, raw)
    if (process.platform !== 'win32') await chmod(file, 0o660)
    ok((await run()).updatedFiles === 1, '超出旧的整文件上限仍重写会话')
    ok(await readFile(file, 'utf8') === expected, '只更新首尾路径，跨块 UTF-8、BOM、CRLF、空行、坏行与无换行结尾保持原样')
    const info = await lstat(file)
    if (process.platform !== 'win32') ok((info.mode & 0o777) === 0o660, '替换后保留原权限，不受 umask 影响')
    ok((await run()).updatedFiles === 0 && (await lstat(file)).ino === info.ino, '重复迁移不替换未改变文件')

    for (const [name, suffix] of [
      ['不完整的末行', '{"missing":'],
      ['过大的单条记录', '"' + 'z'.repeat(1024 * 1024) + '"\n'],
      ['无效 UTF-8', Buffer.from([0xff])]
    ]) {
      const broken = Buffer.concat([Buffer.from(raw + '\n'), Buffer.from(suffix)])
      await writeFile(file, broken)
      const error = await run().then(() => null, (e) => e)
      ok(error?.message.includes(file) && (await readFile(file)).equals(broken), name + '触发明确失败，不覆盖原件')
      ok((await readdir(sessions)).length === 1, '失败后清除临时文件')
    }

    const changing = join(sessions, 'changing.jsonl')
    await writeFile(file, expected)
    const first = pathRecord(old) + '\n'
    await writeFile(changing, first)
    const concurrent = await run().then(() => null, (e) => e)
    ok(concurrent?.message.includes(changing) && await readFile(changing, 'utf8') === first + '{}\n',
      '流式写入期间原文件被追加时，不覆盖新记录')

    await mkdir(old)
    await writeFile(file, JSON.stringify({ text: 'x'.repeat(1024 * 1024), attachment: pathRecord(old) }) + '\n')
    const backup = await m.createDataBackup(root, sessions, old)
    const failed = await m.restoreDataBackup(backup.path, root, [], { mode: 'apply' }).then(() => null, (e) => e)
    const retained = failed?.message.split('Incomplete restore retained: ')[1]?.trim()
    ok(failed?.message.includes('64 MiB') && retained && existsSync(join(retained, 'restore-incomplete.json')) && !existsSync(join(retained, 'restored.json')),
      '应用恢复时重写失败不写完成标记', String(failed))
  })
})
