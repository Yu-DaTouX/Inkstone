import './lib/test-isolate.mjs'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { parseHTML } from 'linkedom'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>')
  const { document } = window
  Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true })
  let calls = 0
  window.yan = {
    prepareHtmlArtifact: async () => ++calls === 1 ? { ok: false } : { ok: true, url: 'about:blank', hash: 'test', nonce: 'test' },
    releaseHtmlArtifact() {}
  }
  const { HtmlPreviewFrame } = await compile('src/renderer/src/features/preview/HtmlPreviewFrame.tsx', {
    packages: 'external', jsx: 'automatic', plugins: [{
      name: 'preview-fixture',
      setup(b) {
        b.onResolve({ filter: /\/ui$/ }, () => ({ namespace: 'stub', path: 'ui' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: `export const EmptyState = () => 'error', Button = () => null, Spinner = Button` }))
      }
    }]
  })
  const root = createRoot(document.getElementById('root'))
  const render = revision => act(async () => root.render(React.createElement(HtmlPreviewFrame, { abs: 'test.html', labels: {}, revision })))
  try {
    await render(0)
    ok(document.body.textContent === 'error', '首次准备失败')
    await render(1)
    ok(calls === 2 && document.querySelector('iframe')?.getAttribute('src') === 'about:blank', '原路径修复后刷新可挂载新 iframe')
  } finally { await act(async () => root.unmount()) }
})
