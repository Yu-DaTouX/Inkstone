import { runSuite } from './lib/test-suite.mjs'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  const src = await readFile('src/renderer/src/t3/components/sidebar/SidebarThreadHeader.tsx', 'utf8')
  const { field } = await compileInline(`
    import React from 'react'
    const Input = 'input', useT = () => key => key
    export function field(isSearching, searchResultCount, activeSearchResultIndex) {
      const searchQuery = 'abc', searchInputRef = null, onSearchKeyDown = () => {}, newThreadShortcutLabel = null
      ${src.slice(src.indexOf('  const t = useT();'), src.indexOf('  return ('))}
      return (${src.slice(src.indexOf('<Input'), src.indexOf('/>', src.indexOf('<Input')) + 2)}).props
    }
  `, { stdin: { loader: 'tsx' } })
  for (const count of [0, 3]) {
    const props = field(true, count, -1)
    assert.equal(props.type, 'search')
    assert.equal(props['aria-activedescendant'], undefined, '过滤结果没有活动选项')
    assert.equal(props['aria-controls'], undefined, '不引用未挂载的弹出列表')
    ok(props['aria-label'] && props.role !== 'combobox', '保留可访问名称和原生搜索语义')
  }
})
