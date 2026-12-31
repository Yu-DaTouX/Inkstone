import './lib/test-isolate.mjs'
import { parseHTML } from 'linkedom'
import { act, createElement } from 'react'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { window } = parseHTML('<html><body><div id="app"></div></body></html>')
  Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const { createRoot } = await import('react-dom/client')
  const { ComputerUseSection } = await compile('src/renderer/src/features/settings/capabilities/ComputerUseSection.tsx', {
    jsx: 'automatic', packages: 'external', plugins: [{ name: 'toggle', setup(builder) {
      builder.onResolve({ filter: /\/(icons|kit|i18n|rows)$/ }, () => ({ path: 'ui', namespace: 'fixture' }))
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ resolveDir: process.cwd(), loader: 'tsx', contents: `
        export const useT = () => key => key
        export const Entry = ({ control, children }) => <div>{control}{children}</div>
        export const SettingsSwitch = ({ checked, onChange }) => <button onClick={() => onChange(!checked)}>{String(checked)}</button>
        export const Warn = ({ children }) => <aside>{children}</aside>
        export const RefreshCw = () => null, Tag = RefreshCw, IconAction = RefreshCw, Actions = RefreshCw, MainAction = RefreshCw, Done = RefreshCw, Meta = RefreshCw
      ` }))
    } }]
  })
  let enabled = false, cancelled = true
  window.yan = { computerUse: {
    status: async () => ({ supported: true, enabled }),
    set: async () => { enabled = true; return { ok: false, cancelled, error: 'fixture failure' } }
  } }
  const app = document.getElementById('app')
  const root = createRoot(app)
  const click = () => act(async () => { app.querySelector('button').click() })
  try {
    await act(async () => root.render(createElement(ComputerUseSection)))
    await click()
    ok(app.textContent === 'true' && !app.querySelector('aside'), '被取代的开关操作刷新状态且不显示错误', app.textContent)
    cancelled = false
    await click()
    ok(app.querySelector('aside')?.textContent === 'fixture failure', '真实失败仍显示错误')
  } finally { await act(async () => root.unmount()) }
})
