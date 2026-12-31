import './lib/test-isolate.mjs'
import React, { act } from 'react'
import { parseHTML } from 'linkedom'
import { runSuite } from './lib/test-suite.mjs'
import { installStoreGlobals, RENDERER_DEFINES } from './lib/session-test-fixtures.mjs'

// 设置里的行内编辑框按 Esc 只退出编辑。设置窗口在 document 上听 Esc，冒泡到那里就会关窗口
await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  installStoreGlobals()
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>')
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Element: window.Element, Node: window.Node, IS_REACT_ACT_ENVIRONMENT: true })
  // react-dom 加载时就判断浏览器支不支持 input 事件，要等 DOM 就位
  document.oninput = null
  const { createRoot } = await import('react-dom/client')
  const saved = []
  const save = async (...args) => { saved.push(args); return { ok: true } }
  const computer = { nickname: '', deviceName: '', pairedAt: 0, state: 'online', via: null, ssh: null }
  window.yan = {
    onPush: () => () => {},
    remote: { saveComputer: save, computers: async () => [{ ...computer, id: 'pc', computerName: 'PC' }, { ...computer, id: 'ssh:1', computerName: 'devbox', linuxHost: 'devbox' }] },
    search: { apiConfig: async () => ({ providers: [] }), setApiKey: save },
    renameApiKey: save
  }
  const ui = await compileInline(`
    export { ControlComputers } from './src/renderer/src/features/settings/general/ControlComputers'
    export { SearchApiSection } from './src/renderer/src/features/settings/capabilities/SearchSection'
    export { ApiKeyList } from './src/renderer/src/features/settings/models/ApiKeyList'
    export { SubscriptionAccountList } from './src/renderer/src/features/settings/models/SubscriptionAccountList'
    export { I18nProvider } from './src/renderer/src/i18n'
    export { ConfirmProvider } from './src/renderer/src/features/settings/capabilities/confirm'
  `, { packages: 'external', jsx: 'automatic', define: RENDERER_DEFINES })
  const h = React.createElement
  const root = createRoot(document.getElementById('root'))
  let closed = 0
  document.addEventListener('keydown', event => { if (event.key === 'Escape') closed += 1 })
  const find = selector => document.querySelector(selector)
  const press = (target, key, extra = {}) => act(async () => {
    const event = new window.Event('keydown', { bubbles: true, cancelable: true })
    target.dispatchEvent(Object.assign(event, { key, ...extra }))
  })
  const key = { id: 'k1', label: '工作', masked: 'sk-…1234', active: true }
  const cases = [
    ['配对电脑改备注', h(ui.ConfirmProvider, null, h(ui.ControlComputers)), () => document.querySelectorAll('[data-testid=v3-devices-control-item]')[0], '[data-testid=v3-computer-rename]'],
    ['Linux 主机改备注', h(ui.ConfirmProvider, null, h(ui.ControlComputers)), () => document.querySelectorAll('[data-testid=v3-devices-control-item]')[1], '[data-testid=v3-computer-rename]'],
    ['搜索服务填 Key', h(ui.SearchApiSection), () => find('[data-testid=cap-search-api-tavily]'), '[data-testid=cap-search-api-add-tavily]'],
    ['API Key 改名', h(ui.ApiKeyList, { provider: 'deepseek', keys: [key], onDone() {} }), () => find('[data-testid=ms-key-deepseek-k1]'), 'button'],
    ['订阅账号改名', h(ui.SubscriptionAccountList, { provider: 'anthropic', name: 'Claude', accounts: [{ key: 'a1', label: '工作', active: true }], disabled: false, onSwitch() {}, onRemove() {}, onRename: save }), () => find('li'), 'button']
  ]
  try {
    for (const [name, element, item, opener] of cases) {
      await act(async () => root.render(h(ui.I18nProvider, { key: name }, element)))
      await act(async () => {})
      await act(async () => item().querySelector(opener).click())
      const input = item().querySelector('input')
      ok(!!input, `${name}：打开编辑框`)
      await press(input, 'Escape', { isComposing: true })
      ok(!closed && !!item().querySelector('input'), `${name}：输入法组字时按 Esc 只取消候选`)
      await press(input, 'Escape')
      ok(!closed && !item().querySelector('input') && !saved.length, `${name}：按 Esc 退出编辑，不保存，设置窗口不关`)
      await act(async () => item().querySelector(opener).click())
      await press([...item().querySelectorAll('button')].at(-1), 'Escape')
      ok(!closed && !item().querySelector('input'), `${name}：焦点在编辑框旁边的按钮上时也一样`)
      await press(item(), 'Escape')
      ok(closed === 1, `${name}：没在编辑时，Esc 照旧交给设置窗口`)
      closed = 0
    }
  } finally { await act(async () => root.unmount()) }
})
