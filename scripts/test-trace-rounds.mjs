import { runSuite } from './lib/test-suite.mjs'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  const source = await readFile('src/renderer/src/features/workbench/TracePane.tsx', 'utf8')
  const section = (a, b) => source.slice(source.indexOf(a), source.indexOf(b, source.indexOf(a)))
  const { trace } = await compileInline(`
    export function trace() {
      const useState = init => [init(), change => { toggled = change(toggled) }]
      ${section('  const [toggled,', '  const [turning,').replace('const [toggled,', 'let [toggled,')}
      return function render(lastId, target, filtering = false) {
        const round = { id: 'chosen' }, targetRound = { id: target }
        ${section('    const open = filtering', '    return [{ id:')}
        const line = { round, open }
        return { open, click() {
          ${section('                setToggled(', '\n')}
        } }
      }
    }
  `)
  const old = trace()
  old('latest').click()
  assert.equal(old('latest', 'chosen').open, true, '手动展开后再定位，仍保持展开')
  const latest = trace()
  latest('chosen').click()
  assert.equal(latest('next').open, false, '收起最后一轮后新增轮次，不自动翻转')
  ok(latest('next', null, true).open && !latest('next').open, '筛选临时展开，不覆盖手动选择')
})
