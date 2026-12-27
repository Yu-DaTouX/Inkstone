import { runSuite } from './lib/test-suite.mjs'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  const source = await readFile('src/renderer/src/features/editor/CodeEditor.tsx', 'utf8')
  const field = source.slice(source.indexOf('class CommentHost '), source.indexOf('  return field\n}') + '  return field\n}'.length)
  const save = source.slice(source.indexOf('  const saveComment ='), source.indexOf('  useEffect(() => {', source.indexOf('  const saveComment =')))
  const { quote } = await compileInline(`
    import { EditorState, StateField, StateEffect, RangeSetBuilder } from '@codemirror/state'
    import { EditorView, WidgetType, Decoration } from '@codemirror/view'
    import { commentQuoteLines } from './src/renderer/src/features/preview/code-line-comment'
    const setCommentSpan = StateEffect.define()
    ${field}
    export function quote(changes) {
      const spanField = commentField(() => {})
      let state = EditorState.create({ doc: 'a\\nb\\nc\\nd', extensions: [spanField] })
      state = state.update({ effects: setCommentSpan.of({ from: 4, to: 5 }) }).state
      state = state.update({ changes }).state
      let result
      const viewRef = { current: { state } }, comment = { start: 3, end: 3, body: ' note ' }
      const onCommentRef = { current: value => result = value }, closeComment = () => {}
      ${save}
      saveComment()
      return result
    }
  `, { packages: 'external' })
  assert.deepEqual(quote({ from: 0, insert: '1\n2\n3\n' }), { start: 6, end: 6, code: 'c', text: 'note' })
  assert.deepEqual(quote({ from: 0, to: 4 }), { start: 1, end: 1, code: 'c', text: 'note' })
  ok(true, '增删上方内容后按高亮范围保存，不越界')
})
