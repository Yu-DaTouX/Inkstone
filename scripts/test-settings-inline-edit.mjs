import './lib/test-isolate.mjs'
import React, { act } from 'react'
import { parseHTML } from 'linkedom'
import { runSuite } from './lib/test-suite.mjs'
import { installStoreGlobals, RENDERER_DEFINES } from './lib/session-test-fixtures.mjs'

// 设置窗口里展开的编辑表单：按 Esc 等于点「取消」，窗口不关；没有表单开着时照旧关窗口
await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  installStoreGlobals()
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>')
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Element: window.Element, SVGElement: window.SVGElement, Node: window.Node, CSS: { escape: String }, IS_REACT_ACT_ENVIRONMENT: true })
  Object.assign(window, { screen: {}, KeyboardEvent: window.Event, getComputedStyle: () => ({}), matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  window.HTMLElement.prototype.scrollIntoView = () => {}
  // react-dom 加载时就判断浏览器支不支持 input 事件，要等 DOM 就位
  document.oninput = null
  const { createRoot } = await import('react-dom/client')

  const saved = []
  const save = async (...args) => { saved.push(args); return { ok: true } }
  const computer = { nickname: '', deviceName: '', pairedAt: 0, state: 'online', via: null, ssh: null }
  const memory = { id: 'm1', version: 1, text: '用中文回答', title: '', anchors: [], category: 'workflow', scope: 'global', provenance: 'manual', pinned: false, updatedAt: 0, sessionId: '', sourceCwd: '', sources: [] }
  const candidate = { id: 'c1', text: '先说结论', category: 'workflow', scope: 'global', reason: 'organized', sessionCount: 1, evidence: [], createdAt: 0, expiresAt: 0 }
  const stub = (own) => new Proxy(own, { get: (target, key) => key in target ? target[key] : String(key).startsWith('on') ? () => () => {} : async () => undefined })
  window.yan = stub({
    apiKeys: async () => ({}),
    codexAccounts: async () => [],
    oauthAccounts: async () => ({}),
    remote: stub({ saveComputer: save, computers: async () => [{ ...computer, id: 'pc', computerName: 'PC' }, { ...computer, id: 'ssh:1', computerName: 'devbox', linuxHost: 'devbox' }] }),
    search: stub({ apiConfig: async () => ({ providers: [] }), setApiKey: save }),
    renameApiKey: save,
    customProviders: async () => [],
    saveCustomProvider: save,
    storage: stub({ info: async () => ({ movable: true, realDir: '/data', dir: '/data', bytes: 0 }), pick: async () => '/new', schedule: save }),
    autoBackups: stub({ list: async () => [] }),
    incompleteRestores: stub({ list: async () => [] }),
    attachments: stub({}),
    localLaunchers: async () => [{ provider: 'lm', name: 'LM', baseUrl: 'http://127.0.0.1:1', command: '', stopCommand: '', idleUnload: true, models: [] }],
    addLocalModel: save,
    piCustom: stub({ readModelsJson: async () => ({ path: 'models.json', providers: [] }), saveCustomProvider: save }),
    projectMemory: async (change) => { if (change) saved.push(change); return { enabled: true, items: [memory], candidates: [candidate], archived: [], revision: 1, pending: 0, readOnly: false } }
  })
  const ui = await compileInline(`
    export { SettingsDialog } from './src/renderer/src/ui/SettingsDialog'
    export { ControlComputers } from './src/renderer/src/features/settings/general/ControlComputers'
    export { SearchApiSection } from './src/renderer/src/features/settings/capabilities/SearchSection'
    export { PiMcpEditor } from './src/renderer/src/features/settings/capabilities/PiMcpEditor'
    export { ModelsSettings } from './src/renderer/src/features/settings/models/ModelsSettings'
    export { useStore } from './src/renderer/src/state/store'
    export { ApiKeyList } from './src/renderer/src/features/settings/models/ApiKeyList'
    export { SubscriptionAccountList } from './src/renderer/src/features/settings/models/SubscriptionAccountList'
    export { CustomEndpointSettings } from './src/renderer/src/features/settings/models/CustomEndpointSettings'
    export { LocalLaunchSettings } from './src/renderer/src/features/settings/models/LocalLaunchSettings'
    export { PiModelsJsonEditor } from './src/renderer/src/features/settings/models/PiModelsJsonEditor'
    export { DataSettings } from './src/renderer/src/features/settings/general/DataSettings'
    export { MemorySettings } from './src/renderer/src/features/settings/projects/ProjectMemorySettings'
    export { I18nProvider } from './src/renderer/src/i18n'
    export { ConfirmProvider } from './src/renderer/src/features/settings/capabilities/confirm'
  `, { packages: 'external', jsx: 'automatic', define: RENDERER_DEFINES })
  ui.useStore.setState({ settings: { projects: [] }, authProviders: [{ id: 'deepseek', name: 'DeepSeek', kind: 'api_key', envVar: '', authKey: 'deepseek', status: 'ready', source: 'auth.json' }] })
  const h = React.createElement
  const root = createRoot(document.getElementById('root'))
  let closed = 0
  const show = (name, element) => act(async () => root.render(h(ui.I18nProvider, { key: name }, h(ui.SettingsDialog, { isOpen: true, onOpenChange: () => { closed++ }, title: '设置', nav: null }, element))))
  const press = (key, extra = {}) => act(async () => { document.dispatchEvent(Object.assign(new window.Event('keydown', { bubbles: true, cancelable: true }), { key, ...extra })) })
  const click = (button) => act(async () => button.click())
  const testid = (id) => () => document.querySelector(`[data-testid="${id}"]`)
  const button = (scope, label) => () => [...(scope()?.querySelectorAll('button') ?? [])].find((item) => label.test(`${item.getAttribute('aria-label') ?? ''}${item.textContent}`))
  const row = (index) => () => document.querySelectorAll('[data-testid=v3-devices-control-item]')[index]
  const computers = h(ui.ConfirmProvider, null, h(ui.ControlComputers))
  const key = { id: 'k1', label: '工作', masked: 'sk-…1234', active: true }
  function Mcp() {
    const [open, setOpen] = React.useState(false)
    return open ? h(ui.PiMcpEditor, { lang: 'zh-CN', mode: 'add', onSubmit: save, onCancel: () => setOpen(false) }) : h('button', { 'data-testid': 'mcp-add', onClick: () => setOpen(true) })
  }
  const foldOf = (id) => () => document.querySelector(`[data-testid=${id}] button, button[data-testid=${id}]`)
  const fold = foldOf('ms-custom-toggle')
  // 名字、内容、打开用的按钮、表单里的一个元素、要先展开的折叠
  const cases = [
    ['配对电脑改备注', computers, button(row(0), /改备注/), () => row(0)().querySelector('input')],
    ['Linux 主机改备注', computers, button(row(1), /改备注/), () => row(1)().querySelector('input')],
    ['搜索服务填 Key', h(ui.SearchApiSection), testid('cap-search-api-add-tavily'), testid('cap-search-api-key-tavily')],
    ['API Key 改名', h(ui.ApiKeyList, { provider: 'deepseek', keys: [key], onDone() {} }), button(testid('ms-key-deepseek-k1'), /改/), () => document.querySelector('li input')],
    ['订阅账号改名', h(ui.SubscriptionAccountList, { provider: 'anthropic', name: 'Claude', accounts: [{ key: 'a1', label: '工作', active: true }], disabled: false, onSwitch() {}, onRemove() {}, onRename: save }), button(() => document.querySelector('li'), /改/), () => document.querySelector('li input')],
    ['模型服务填新 Key', h(ui.ModelsSettings), testid('ms-set-deepseek'), () => document.querySelector('form input[type=password]')],
    ['新增自定义服务', h(ui.CustomEndpointSettings), testid('ms-custom-add'), testid('ms-custom-form'), fold],
    ['本地服务加模型', h(ui.LocalLaunchSettings), testid('ms-local-add-model-lm'), testid('ms-local-add-form-lm')],
    ['models.json 新增', h(ui.PiModelsJsonEditor), testid('pi-models-add-provider'), testid('pi-models-provider-form')],
    ['MCP 服务', h(Mcp), testid('mcp-add'), testid('pi-mcp-editor')],
    ['加记忆', h(ui.MemorySettings), testid('memory-add-btn'), testid('memory-add-form')],
    ['改记忆', h(ui.MemorySettings), testid('memory-edit'), testid('memory-editor')],
    ['忘记记忆的确认', h(ui.MemorySettings), testid('memory-forget'), testid('memory-confirm')],
    ['改待确认的记忆', h(ui.MemorySettings), button(testid('memory-candidate-item'), /改|编辑/), () => document.querySelector('[data-testid=memory-candidate-item] textarea')],
    ['换数据位置', h(ui.DataSettings), testid('v3-data-move'), testid('v3-data-move-confirm'), foldOf('v3-data-advanced')]
  ]
  try {
    for (const [name, element, opener, form, unfold] of cases) {
      await show(name, element)
      for (let i = 0; i < 20 && !opener(); i++) await act(async () => new Promise((done) => setTimeout(done, 10)))
      if (unfold) await click(unfold())
      saved.length = closed = 0
      ok(!!opener(), `${name}：能打开`)
      await click(opener())
      const opened = !!form()
      await press('Escape', { isComposing: true })
      ok(opened && !!form() && !closed, `${name}：输入法组字时按 Esc 只取消候选`)
      await press('Escape')
      ok(!form() && !closed && !saved.length, `${name}：按 Esc 退出表单，不保存，设置窗口不关`)
      await press('Escape')
      ok(closed === 1, `${name}：没有表单开着时，Esc 照旧关设置窗口`)
    }
    await show('折叠', h(ui.CustomEndpointSettings))
    await act(async () => {})
    await click(fold())
    await click(testid('ms-custom-add')())
    await click(fold())
    closed = 0
    await press('Escape')
    ok(closed === 1 && !!testid('ms-custom-form')(), '表单收在折叠里看不见时，Esc 直接关设置窗口')
    await show('两个表单', h(ui.MemorySettings))
    await act(async () => {})
    await click(testid('memory-add-btn')())
    await click(testid('memory-edit')())
    Object.defineProperty(document, 'activeElement', { configurable: true, value: testid('memory-add-input')() })
    closed = 0
    await press('Escape')
    ok(!testid('memory-add-form')() && !!testid('memory-editor')(), '同时开着两个表单：先退焦点所在的')
    Object.defineProperty(document, 'activeElement', { configurable: true, value: document.body })
    await press('Escape')
    ok(!testid('memory-editor')() && !closed, '同时开着两个表单：再按一次退另一个，窗口不关')
  } finally { await act(async () => root.unmount()) }
})
