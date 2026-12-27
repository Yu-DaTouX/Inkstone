import './lib/test-isolate.mjs'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { parseHTML } from 'linkedom'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>')
  const { document } = window
  Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true })
  const { PrivateText, PrivateBlock, FRICTION_PRIVATE_SELECTOR } = await compileInline(`
    export { PrivateText, PrivateBlock } from './src/renderer/src/ui-coss/private-mask'
    export { FRICTION_PRIVATE_SELECTOR } from './src/shared/friction'
  `, { packages: 'external', jsx: 'automatic' })
  const root = createRoot(document.getElementById('root'))
  try {
    for (const value of ['demo@example.invalid', '000001', 'fixture-qr']) {
      const qr = value === 'fixture-qr'
      await act(async () => root.render(React.createElement(qr ? PrivateBlock : PrivateText, {
        key: value, showLabel: '显示', hideLabel: '隐藏', value, size: 32
      }, qr ? React.createElement('svg', { 'data-value': value }) : null)))
      const button = document.querySelector('button')
      const hidden = () => !document.querySelector(FRICTION_PRIVATE_SELECTOR) && !button.outerHTML.includes(value)
      ok(hidden(), '遮住时不含明文，也不阻止页面截图')
      await act(async () => button.click())
      ok(button.outerHTML.includes(value) && button.matches(FRICTION_PRIVATE_SELECTOR), '显示时文字、提示属性与二维码都位于记录器阻断范围内')
      await act(async () => button.click())
      ok(hidden(), '收起后移除敏感内容并恢复截图')
    }
  } finally { await act(async () => root.unmount()) }
})
