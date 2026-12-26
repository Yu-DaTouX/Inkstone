import { runSuite } from './lib/test-suite.mjs'
import { writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { join } from 'node:path'

await runSuite(import.meta.url, async (ok, compile, { tempDir }) => {
  const { loadReplayJournal, readJournal } = await compile('src/main/workflows/journal.ts')
  const path = join(await tempDir('inkstone-journal-errors-'), 'journal.jsonl')
  await writeFile(path, '{"kind":"future","attempt":1,"at":1}\n')
  await assert.rejects(loadReplayJournal(path, false), /未知记录|Unknown journal entry/)
  await writeFile(path, '{bad\n')
  await assert.rejects(loadReplayJournal(path, false), /格式损坏|Malformed run journal/)
  ok(readJournal('{bad\n').size === 0, '宽松读取仍跳过损坏行')
})
