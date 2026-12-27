import './lib/test-isolate.mjs'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { parseHTML } from 'linkedom'
import assert from 'node:assert/strict'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  const { window } = parseHTML('<html><body><div></div></body></html>')
  const values = new Map()
  const localStorage = { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) }
  Object.assign(globalThis, { window, document: window.document, localStorage, IS_REACT_ACT_ENVIRONMENT: true })
  const { useViewedFiles } = await compileInline(`
    export { useViewedFiles } from './src/renderer/src/features/github/use-viewed-files'
  `, { packages: 'external' })
  const actions = {}
  function Tab({ id }) {
    const [viewed, changeViewed] = useViewedFiles()
    actions[id] = on => changeViewed(id, on)
    return viewed.join(',')
  }
  const root = createRoot(document.querySelector('div'))
  const render = (...keys) => act(async () => root.render(keys.map(id => React.createElement(Tab, { key: id, id }))))
  try {
    await render('A', 'B')
    await act(async () => actions.A(true))
    await act(async () => actions.B(true))
    assert.deepEqual(JSON.parse(values.get('inkstone.github.pr.viewed')), ['A', 'B'])
    assert.equal(document.body.textContent, 'A,BA,B')
    await act(async () => actions.A(false))
    await render('reopened')
    ok(document.body.textContent === 'B', '取消 A 并重新打开后仍保留 B 的已读记录')
  } finally { await act(async () => root.unmount()) }
})
