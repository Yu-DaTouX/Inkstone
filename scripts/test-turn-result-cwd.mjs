import { runSuite } from './lib/test-suite.mjs'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  const result = await readFile('src/renderer/src/features/session/TurnOutcome.tsx', 'utf8')
  const view = await readFile('src/renderer/src/features/session/TurnView.tsx', 'utf8')
  const { preview } = await compileInline(`
    const useMemo = fn => fn(), useStore = select => select({ session: { cwd: 'C:/main' } })
    const TurnChanges = () => null
    const NO_PATHS = []
    ${result.slice(result.indexOf('export function TurnResult('))}
    export function preview(sourceCwd) {
      const sourceTurn = { response: sourceCwd ? { sourceCwd } : undefined }, scope = { cwd: 'C:/child' }
      ${view.slice(view.indexOf('  const focusedCwd ='), view.indexOf('  const scopedMessages ='))}
      const turn = { tools: [] }, changes = { files: [{path: 'same.ts'}] }
      const card = TurnResult({ turn, changes, cwd: changeCwd, readOnly: true, text: '' })
      return card.props.children.props.previewCwd
    }
  `, { stdin: { loader: 'tsx' }, packages: 'external', jsx: 'automatic' })
  assert.equal(preview(), 'C:/child')
  assert.equal(preview('C:/historic'), 'C:/historic')
  ok(true, '无正文的只读子代理结果使用子目录，有记录时按原始来源位置预览')
})
