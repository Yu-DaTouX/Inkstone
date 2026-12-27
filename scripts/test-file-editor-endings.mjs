import { runSuite } from './lib/test-suite.mjs'
import { EditorState } from '@codemirror/state'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, compile, { tempDir }) => {
  const root = await tempDir('inkstone-endings-')
  const file = join(root, 'mixed.txt')
  const { readEditableFile, writeEditableFile } = await compile('src/main/file-editor.ts', { electron: true })
  const { changedText } = await compile('src/renderer/src/features/editor/editor-text.ts')
  const input = 'abc\r\ndef\nghi\r\njkl\n'
  await writeFile(file, input)
  const view = await readEditableFile(root, 'mixed.txt')
  const state = EditorState.create({ doc: view.text })
  const edit = state.update({ changes: [{ from: 4, to: 5, insert: 'D' }, { from: 12, insert: 'new\n' }] })
  const result = changedText(view.text, edit)
  const saved = await writeEditableFile(root, 'mixed.txt', result, view.hash)
  ok(saved.status === 'saved', '混合行尾可保存')
  assert.deepEqual(await readFile(file), Buffer.from('abc\r\nDef\nghi\r\nnew\njkl\n'))
  const remove = edit.state.update({ changes: { from: 2, to: 6 } })
  assert.equal(changedText(result, remove), 'abf\nghi\r\nnew\njkl\n')
})
