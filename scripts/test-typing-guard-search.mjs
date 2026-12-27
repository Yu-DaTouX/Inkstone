import { runSuite } from './lib/test-suite.mjs'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  const read = path => readFile('src/renderer/src/' + path, 'utf8')
  const [model, sidebar, combo] = await Promise.all([read('t3/components/chat/ModelPickerContent.tsx'), read('t3/shell/T3SidebarShell.tsx'), read('ui/Combobox.tsx')])
  const part = (src, a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a)))
  const { run } = await compileInline(`
    import { isImeComposing } from './src/renderer/src/ui/cx'
    export function run(key, isComposing, keyCode) {
      const events = []
      const event = () => ({ key, keyCode, nativeEvent: { isComposing }, preventDefault() { this.defaultPrevented = true; events.push('prevent') }, stopPropagation() {} })
      const useCallback = f => f, search = { threads: ['fixture'], matches: [] }, clearSearch = () => events.push('clear'), openView = () => events.push('open')
      ${part(sidebar, '  const onSearchKeyDown =', '  useEffect(')}
      onSearchKeyDown(event())
      const showSidebar = false, highlightedModelKeyRef = { current: 'm' }, LEGACY_ROW_KEY = 'legacy'
      const parseModelPickerModelKey = () => ({ slug: 'model' }), handleModelSelect = () => events.push('select'), onRequestClose = () => events.push('close')
      const onKeyDown = ${part(model, 'onKeyDown={(e) => {', '\n              }}').slice(11)} }
      const state = { selectHighlighted: () => events.push('fallback') }
      ${part(combo, '  const handleKeyDown =', '  const activeIndex =')}
      handleKeyDown(event())
      return events
    }
  `)
  for (const key of ['Enter', 'Escape']) {
    assert.deepEqual(run(key, true, 13), [])
    assert.deepEqual(run(key, false, 229), [])
    assert.deepEqual(run(key, false, 13), ['prevent', key === 'Enter' ? 'open' : 'clear', 'prevent', key === 'Enter' ? 'select' : 'close'])
  }
  ok(true, '组字 Enter、Escape 不触发搜索和模型选择，普通按键仍可用')
})
