import { runSuite } from './lib/test-suite.mjs'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { parseHTML } from 'linkedom'

const STUBS = {
  '../../../i18n': "export const useI18n = () => ({ lang: 'zh-CN' })",
  '../../../state/antigravity-discovery': "export const useAntigravityDiscovery = () => ({ discovery: globalThis.__agDiscovery, discover() {} })",
  // 桩里调用真实 hook，才能暴露条件调用 useStore 导致的 hook 次序变化
  '../../../state/store': "import { useState } from 'react'; export const useStore = (select) => { useState(0); return select(globalThis.__agState) }",
  '../../../patterns/provider-favicon': 'export const providerFavicon = () => null',
  '../../../ui/icons': "export const RefreshCw = () => null",
  '../coss/kit': `import { createElement } from 'react'
    const pass = (tag) => ({ children, variant, size, ...rest }) => createElement(tag, rest, children)
    export const Badge = pass('span')
    export const Button = pass('button')
    export const SettingsInlineAlert = pass('p')
    export const SettingsLine = ({ label, description, control }) => createElement('div', null, label, description, control)`
}

await runSuite(import.meta.url, async (ok, compile) => {
  const { AntigravitySettingsRow } = await compile('src/renderer/src/features/settings/models/AntigravitySettingsRow.tsx', {
    packages: 'external',
    jsx: 'automatic',
    plugins: [{ name: 'ag-settings-row-stubs', setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => Object.hasOwn(STUBS, args.path) ? { path: args.path, namespace: 'ag-row-stub' } : undefined)
      b.onLoad({ filter: /.*/, namespace: 'ag-row-stub' }, (args) => ({ contents: STUBS[args.path], loader: 'js', resolveDir: process.cwd() }))
    } }]
  })
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>')
  const saved = { window: globalThis.window, document: globalThis.document, IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT }
  Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const errors = []
  const realError = console.error
  console.error = (...args) => { errors.push(args.map(String).join(' ')) }
  globalThis.__agState = { session: { cwd: '/proj', antigravity: { tier: { name: '会话套餐' } } }, settings: { cwd: '/proj' } }
  const root = createRoot(document.getElementById('root'), { onUncaughtError: (error) => errors.push(String(error)) })
  const render = () => act(async () => root.render(React.createElement(AntigravitySettingsRow)))
  const badge = () => document.querySelector('[data-testid="ms-antigravity-tier"]')?.textContent
  try {
    globalThis.__agDiscovery = { loading: true }
    await render()
    ok(badge() === '会话套餐', '检测结果还没有套餐时显示当前会话的套餐')
    globalThis.__agDiscovery = { models: [{ id: 'm', name: 'M' }], tier: { name: '检测套餐' } }
    await render()
    ok(errors.length === 0 && badge() === '检测套餐', '检测结果带上套餐后重渲染不改变 hook 次序、不报错', errors.join('\n'))
    globalThis.__agDiscovery = { loading: true }
    await render()
    ok(errors.length === 0 && badge() === '会话套餐', '检测结果再次失去套餐时仍能回落到会话套餐', errors.join('\n'))
  } finally {
    await act(async () => root.unmount())
    console.error = realError
    delete globalThis.__agDiscovery
    delete globalThis.__agState
    Object.assign(globalThis, saved)
  }
})
