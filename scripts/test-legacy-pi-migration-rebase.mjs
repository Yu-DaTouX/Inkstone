import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withTestDir } from './lib/test-env.mjs'
import { runSuite } from './lib/test-suite.mjs'

const fault = {
  name: 'migration-write-fault',
  setup(build) {
    build.onResolve({ filter: /^node:fs\/promises$/ }, ({ importer }) =>
      importer.endsWith('atomic-write.ts') ? { path: 'promises', namespace: 'migration-write-fault' } : undefined)
    build.onLoad({ filter: /.*/, namespace: 'migration-write-fault' }, () => ({ loader: 'js', contents: `
      export * from 'node:fs/promises';
      import { open as realOpen } from 'node:fs/promises';
      export async function open(path, flags, ...options) {
        const handle = await realOpen(path, flags, ...options);
        const file = globalThis.rebaseFaultFile;
        if (flags !== 'wx' || !file || !path.startsWith(file + '.')) return handle;
        return {
          async writeFile(content, ...args) {
            await handle.writeFile(content.slice(0, 20), ...args);
            throw Object.assign(new Error('ENOSPC fixture'), { code: 'ENOSPC' });
          },
          close: () => handle.close()
        };
      }
    ` }))
  }
}

await runSuite(import.meta.url, async (ok, compile) => {
  await withTestDir('inkstone-legacy-rebase-', async (root) => {
    process.env.YAN_LOG_DIR = join(root, 'logs')
    const { runLegacyPiMigration } = await compile('src/main/legacy-pi-migration.ts', { plugins: [fault] })
    const { LEGACY_MIGRATION_MARKER, LEGACY_MIGRATION_PROGRESS } = await compile('src/main/paths.ts')
    const setup = async (name) => {
      const legacySource = join(root, name, 'legacy-agent')
      const targetRoot = join(root, name, 'inkstone')
      await mkdir(legacySource, { recursive: true })
      return { mode: 'default', legacySource, targetRoot }
    }

    const plan = await setup('interrupted')
    const oldSessions = join(plan.legacySource, 'sessions')
    const oldYan = join(plan.legacySource, 'yan')
    const newSessions = join(plan.targetRoot, 'pi-agent', 'sessions')
    const movedFile = join(newSessions, 'example.jsonl')
    await mkdir(oldSessions, { recursive: true })
    await mkdir(oldYan, { recursive: true })
    const original = JSON.stringify({ type: 'session', id: 'example', path: join(oldSessions, 'example.jsonl') }) + '\n' + JSON.stringify({ type: 'message', message: { role: 'user', content: 'retain this record' } }) + '\n'
    await writeFile(join(oldSessions, 'example.jsonl'), original)
    await writeFile(join(oldYan, 'desktop.json'), '{}')
    globalThis.rebaseFaultFile = movedFile
    try {
      const interrupted = await runLegacyPiMigration(plan, undefined, 'move')
      ok(!interrupted.ok && interrupted.error.includes('ENOSPC fixture') && !existsSync(join(plan.targetRoot, LEGACY_MIGRATION_MARKER)), '临时文件写一半失败时，不写迁移完成标记', JSON.stringify(interrupted))
      ok(await readFile(movedFile, 'utf8') === original && !existsSync(oldSessions), '会话已经同盘移动时，唯一的现有文件完整保留')
    } finally {
      delete globalThis.rebaseFaultFile
    }
    const result = await runLegacyPiMigration(plan)
    const lines = (await readFile(movedFile, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
    ok(result.ok && result.choice === 'move' && lines[0].path === movedFile && lines[1].message.content === 'retain this record', '重试能完成路径重写且没有丢失后面的消息', JSON.stringify(result))

    const oldJournal = await setup('legacy-tail')
    const brokenRoot = join(oldJournal.targetRoot, 'pi-agent', 'sessions')
    const brokenFile = join(brokenRoot, 'example.jsonl')
    const progress = join(oldJournal.targetRoot, LEGACY_MIGRATION_PROGRESS)
    await mkdir(brokenRoot, { recursive: true })
    await mkdir(join(oldJournal.targetRoot, 'yan'), { recursive: true })
    await writeFile(brokenFile, '{"type":"session","id":"example"}\n{"type":"messa')
    await writeFile(progress, JSON.stringify({ version: 2, from: oldJournal.legacySource, choice: 'move', entries: ['yan', 'sessions'] }))
    const stopped = await runLegacyPiMigration(oldJournal)
    ok(!stopped.ok && stopped.error.includes(brokenFile) && existsSync(progress) && !existsSync(join(oldJournal.targetRoot, LEGACY_MIGRATION_MARKER)), '续迁发现旧版已截断文件时保留记录，不报完成', JSON.stringify(stopped))
    ok((await readFile(brokenFile, 'utf8')).endsWith('{"type":"messa'), '识别出旧文件不完整时仍保留原件')
  })
})
