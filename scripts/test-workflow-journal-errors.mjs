import { runSuite } from './lib/test-suite.mjs'
import { readFile, truncate, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { join } from 'node:path'

await runSuite(import.meta.url, async (ok, compile, { tempDir }) => {
  const { JournalWriter, initializeJournal, loadReplayJournal, readJournal } = await compile('src/main/workflows/journal.ts')
  const path = join(await tempDir('inkstone-journal-errors-'), 'journal.jsonl')
  await writeFile(path, '{"kind":"future","attempt":1,"at":1}\n')
  await assert.rejects(loadReplayJournal(path, false), /未知记录|Unknown journal entry/)
  await writeFile(path, '{bad\n')
  await assert.rejects(loadReplayJournal(path, false), /格式损坏|Malformed run journal/)
  ok(readJournal('{bad\n').size === 0, '宽松读取仍跳过损坏行')

  {
    // 砚被强制结束时，一批结果已经写进日志、校验记录还没来得及换成新的（两次落盘之间）
    const file = join(await tempDir('inkstone-journal-kill-'), 'journal.jsonl')
    const entry = (seq, status) => ({ kind: 'model', seq, index: seq, hash: `h${seq}`, status, attempt: 1, at: 1, ...(status === 'done' ? { result: `答${seq}` } : {}) })
    await writeFile(file, '')
    await initializeJournal(file, Buffer.alloc(0))
    const writer = new JournalWriter(file, Buffer.alloc(0))
    await writer.append(entry(0, 'done'))
    const checkpoint = await readFile(`${file}.checkpoint`, 'utf8')
    void writer.append(entry(1, 'done'))
    await writer.append(entry(2, 'running'))
    await writeFile(`${file}.checkpoint`, checkpoint)

    const journal = await loadReplayJournal(file, true).catch((error) => error)
    ok(journal.models?.get(0)?.result === '答0' && journal.models.get(1)?.result === '答1' && journal.models.get(2)?.status === 'running', '写完日志、没写完校验记录时被强制结束：仍能续跑，已有结果都保留', String(journal.message ?? ''))
    const resumed = new JournalWriter(file, journal.data)
    await resumed.flush()
    ok(!resumed.failure && (await resumed.append(entry(2, 'done'))), '续跑后校验记录跟上，能继续往下写', resumed.failure)

    await truncate(file, (await readFile(file)).indexOf(10) + 1)
    await assert.rejects(loadReplayJournal(file, true), /校验记录不符|integrity record/)
    ok(true, '日志真的少了已记录的内容：照旧拒绝续跑')
    const lines = (await readFile(file, 'utf8')).replace('答0', '改0')
    await writeFile(file, lines)
    await assert.rejects(loadReplayJournal(file, true), /校验记录不符|integrity record/)
    ok(true, '日志内容被改过：照旧拒绝续跑')
  }
})
