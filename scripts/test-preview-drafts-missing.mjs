import { runSuite } from './lib/test-suite.mjs'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  const pane = await readFile('src/renderer/src/features/preview/PreviewPane.tsx', 'utf8')
  const selection = pane.slice(pane.indexOf('  const activeAbs ='), pane.indexOf('  const wantEditor ='))
  const display = pane.slice(pane.indexOf('      {pathRow}') + '      {pathRow}'.length, pane.indexOf('        <PreviewBody')).trim().slice(1)
  const { render } = await compileInline(`
    import { draftIsDirty } from './src/renderer/src/features/preview/preview-drafts'
    export function render(path, drafts) {
      const view = { kind: 'problem', name: 'a.txt', problem: { kind: 'missing' } }
      const text = {}, attachedPreview = null, previewTabs = null, activePath = path, sourceChoice = null, liveMatch = false
      const managedArtifactName = () => null, prefersRenderedHtml = () => false
      const CodeEditor = () => null, viewSettings = {}, commentLabels = {}, addComment = () => {}
      const saveDraft = () => { throw new Error('不能写回缺失文件') }
      ${selection}
      return ${display}null)
    }
  `, { stdin: { loader: 'tsx' }, jsx: 'automatic', packages: 'external' })
  const drafts = new Map([['a.txt', { abs: 'a.txt', original: 'old', text: '未保存' }]])
  const editor = render('a.txt', drafts)
  assert.equal(editor?.props.value, '未保存')
  ok(editor.props.readOnly, '缺失文件的草稿可只读复制')
  editor.props.onSave()
  assert.equal(render('b.txt', drafts), null)
  drafts.get('a.txt').text = 'old'
  assert.equal(render('a.txt', drafts), null)
})
