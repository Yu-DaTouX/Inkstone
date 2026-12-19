import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const pages = await compile('src/renderer/src/t3/adapters/panel-subtabs.ts')
  const store = await compile('src/renderer/src/state/panel-subtabs.ts')

  const calls = []
  const browser = {
    items: [{ id: 'a', label: 'Alpha', pageUrl: 'https://a.test/', site: 'a.test' }, { id: 'b', label: 'Beta', busy: true }],
    active: 'b',
    actions: { select: (id) => calls.push(`select:${id}`), close: (id) => calls.push(`close:${id}`) }
  }
  const tabs = [
    { id: 'changes', kind: 'changes', label: '改动' },
    { id: 'browser', kind: 'browser', label: '浏览器' },
    { id: 'files', kind: 'files', label: '文件' }
  ]
  const subsOf = (id) => (id === 'browser' ? browser : undefined)

  const onChanges = pages.expandPanelTabs(tabs, 'changes', subsOf)
  ok(onChanges.tabs.map((tab) => tab.label).join(',') === '改动,Alpha,Beta,文件', '浏览器的每个网页各占一个右栏标签，其余面板不变', onChanges.tabs.map((tab) => tab.label))
  ok(onChanges.activeId === 'changes', '当前是普通面板时选中它自己')
  const alpha = onChanges.tabs[1]
  ok(alpha.panelId === 'browser' && alpha.kind === 'browser' && alpha.siteName === 'a.test' && alpha.faviconUrl === 'https://a.test/', '网页标签带站点图标信息，并记得自己属于浏览器面板', alpha)
  ok(onChanges.tabs[2].badge === 'pending', '正在忙的一页带忙碌点')
  ok(JSON.stringify(onChanges.chips.get(alpha.id)) === JSON.stringify({ surfaceId: 'browser', subId: 'a' }), '标签能反查到面板和网页')

  const onBrowser = pages.expandPanelTabs(tabs, 'browser', subsOf)
  ok(onBrowser.activeId === pages.subChipId('browser', 'b'), '当前是浏览器时选中当前网页对应的标签', onBrowser.activeId)
  const stale = pages.expandPanelTabs(tabs, 'browser', (id) => (id === 'browser' ? { ...browser, active: 'gone' } : undefined))
  ok(stale.activeId === pages.subChipId('browser', 'a'), '当前页对不上时退回第一页')
  const empty = pages.expandPanelTabs(tabs, 'browser', (id) => (id === 'browser' ? { ...browser, items: [] } : undefined))
  ok(empty.tabs.map((tab) => tab.id).join(',') === 'changes,browser,files' && empty.activeId === 'browser', '没有内部页时仍是一个面板标签')

  const order = onChanges.tabs.map((tab) => tab.id)
  const b = pages.subChipId('browser', 'b')
  ok(pages.surfaceMoveIndex(order, onChanges.chips, 'files', 0) === 0, '把「文件」拖到最前：排第一')
  ok(pages.surfaceMoveIndex(order, onChanges.chips, 'files', 2) === 2, '落在两页网页之间：浏览器整组算在前面', pages.surfaceMoveIndex(order, onChanges.chips, 'files', 2))
  ok(pages.surfaceMoveIndex(order, onChanges.chips, b, 0) === 0, '拖一页网页到最前：整个浏览器排第一')
  ok(pages.surfaceMoveIndex(order, onChanges.chips, b, 3) === 2, '拖一页网页到最后：整个浏览器排在文件之后')
  ok(pages.surfaceMoveIndex(order, onChanges.chips, b, 1) === 1, '拖到同组另一页旁边：位置不变')

  ok(pages.stepChip(order, b, 1) === 'files', 'Ctrl+PageDown 在网页和面板之间逐个走')
  ok(pages.stepChip(order, 'files', 1) === 'changes', '走到最后绕回第一个')
  ok(pages.stepChip(order, 'changes', -1) === 'files', '反向绕回最后一个')
  ok(pages.stepChip([], null, 1) === null, '没有标签时不动')

  const key = store.panelSubTabsKey('s:one', 'browser')
  store.usePanelSubTabs.getState().publish(key, browser)
  ok(store.panelSubTabsOf('s:one', 'browser') === browser, '面板交出的内部页按会话和面板记下')
  ok(store.panelSubTabsOf('s:two', 'browser') === undefined, '别的会话查不到')
  store.usePanelSubTabs.getState().publish(store.panelSubTabsKey('s:one', 'terminal'), { ...browser, items: [] })
  ok(store.panelSubTabsOf('s:one', 'terminal') === undefined, '空列表当作没有内部页')
  store.usePanelSubTabs.getState().publish(key, null)
  ok(store.panelSubTabsOf('s:one', 'browser') === undefined, '面板卸下后清掉')
  ok(calls.length === 0, '展开本身不触发任何动作')
})
