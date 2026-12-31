import './lib/test-isolate.mjs'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { parseHTML } from 'linkedom'
import { runSuite } from './lib/test-suite.mjs'
import { installStoreGlobals, RENDERER_DEFINES } from './lib/session-test-fixtures.mjs'

// 改备注时按 Esc 只退出编辑。设置窗口在 document 上听 Esc，冒泡到那里就会关窗口
await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  installStoreGlobals()
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>')
  Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const saved = []
  const base = { nickname: '', deviceName: '', pairedAt: 0, state: 'online', via: null, ssh: null }
  window.yan = { onPush: () => () => {}, remote: {
    computers: async () => [{ ...base, id: 'pc', computerName: 'PC' }, { ...base, id: 'ssh:1', computerName: 'devbox', linuxHost: 'devbox' }],
    saveComputer: async (...args) => { saved.push(args) }
  } }
  const { ControlComputers, I18nProvider, ConfirmProvider } = await compileInline(`
    export { ControlComputers } from './src/renderer/src/features/settings/general/ControlComputers'
    export { I18nProvider } from './src/renderer/src/i18n'
    export { ConfirmProvider } from './src/renderer/src/features/settings/capabilities/confirm'
  `, { packages: 'external', jsx: 'automatic', define: RENDERER_DEFINES })
  const root = createRoot(document.getElementById('root'))
  let closed = 0
  document.addEventListener('keydown', event => { if (event.key === 'Escape') closed += 1 })
  const rows = () => [...document.querySelectorAll('[data-testid=v3-devices-control-item]')]
  const press = async (target, key, extra = {}) => act(async () => {
    const event = new window.Event('keydown', { bubbles: true, cancelable: true })
    target.dispatchEvent(Object.assign(event, { key, ...extra }))
  })
  try {
    await act(async () => root.render(React.createElement(I18nProvider, null, React.createElement(ConfirmProvider ?? React.Fragment, null, React.createElement(ControlComputers)))))
    await act(async () => {})
    ok(rows().length === 2, '配对的电脑和 Linux 主机都列出来')
    for (const [index, name] of [[0, '配对的电脑'], [1, 'Linux 主机']]) {
      await act(async () => rows()[index].querySelector('[data-testid=v3-computer-rename]').click())
      const input = rows()[index].querySelector('input')
      ok(!!input, `${name}：点开改备注`)
      await press(input, 'Escape', { isComposing: true })
      ok(!closed && !!rows()[index].querySelector('input'), `${name}：输入法里按 Esc 只取消候选`)
      await press(input, 'Escape')
      ok(!closed && !rows()[index].querySelector('input') && !saved.length, `${name}：按 Esc 退出改备注，不保存，设置窗口不关`)
    }
    await press(rows()[1], 'Escape')
    ok(closed === 1, '没在改备注时，Esc 照旧交给设置窗口')
  } finally { await act(async () => root.unmount()) }
})
