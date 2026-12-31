#!/usr/bin/env node
import './lib/test-isolate.mjs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseHTML } from 'linkedom'
import ts from 'typescript'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { window } = parseHTML('<!doctype html><html><body></body></html>')
  const memory = new Map()
  globalThis.window = window
  globalThis.document = window.document
  globalThis.localStorage = {
    getItem: (k) => (memory.has(k) ? memory.get(k) : null),
    setItem: (k, v) => memory.set(k, String(v)),
    removeItem: (k) => memory.delete(k)
  }
  window.setTimeout = setTimeout
  const mod = await compile(null, {
    stdin: {
      contents: `export * from './src/renderer/src/state/right-panel'
export * from './src/renderer/src/state/pane-layout'
export * from './src/renderer/src/state/split-interaction'
export { createSessionScope } from './src/renderer/src/state/session-scope'
export * from './src/renderer/src/app/pane-workspace-layout'
export { useSplitView } from './src/renderer/src/state/split-view'`,
      resolveDir: resolve('.'),
      loader: 'ts'
    },
    packages: 'external'
  })
  const { useRightPanel, panelKeyFor, panelActionsFor, toolSurface, usePaneLayout, readPaneLayout, writePaneLayout, sanitizePaneLayout, PANE_LAYOUT_KEY, PANE_LAYOUT_LIMIT, noteTileInteraction, focusInteractedTile, createSessionScope, paneBarLayout, defaultPanePanelWidth, PANE_PANEL_WIDTH_MIN } = mod

  // 两边各开各的右栏
  const a = panelKeyFor('a')
  const b = panelKeyFor('b')
  const entry = (key) => useRightPanel.getState().byKey[key]
  panelActionsFor(a).open(toolSurface('files'))
  panelActionsFor(b).open(toolSurface('terminal'))
  ok(entry(a).open && entry(a).active === 'files' && entry(b).open && entry(b).active === 'terminal', '左边开文件、右边开终端，各记各的')
  const leftBefore = entry(a)
  panelActionsFor(b).setOpen(false)
  ok(!entry(b).open && entry(b).surfaces.length === 1 && entry(a) === leftBefore, '关掉右边的右栏：左边不动，右边的标签还记着')
  panelActionsFor(b).setOpen(true)
  ok(entry(b).open && entry(b).active === 'terminal', '再打开还是原来的终端')
  useRightPanel.getState().load('b')
  ok(entry(a) === leftBefore, '焦点换到右边，左边的右栏不变')
  panelActionsFor(a).open(toolSurface('changes'))
  ok(entry(a).active === 'changes' && entry(b).active === 'terminal', '焦点在右边时也能在左边开标签，不会开到右边去')

  // 每格的尺寸和会话栏开关
  usePaneLayout.getState().adopt(a)
  usePaneLayout.getState().patch(a, { bar: true, panelWidth: 420 })
  usePaneLayout.getState().patch(b, { bar: false, barOver: true })
  ok(usePaneLayout.getState().byKey[a].panelWidth === 420 && usePaneLayout.getState().byKey[a].bar === true && usePaneLayout.getState().byKey[b].bar === false && usePaneLayout.getState().byKey[b].panelWidth === undefined, '会话栏开关和右栏宽度按会话分开记')
  const same = usePaneLayout.getState().byKey
  usePaneLayout.getState().patch(a, { panelWidth: 420 })
  usePaneLayout.getState().adopt(a)
  ok(usePaneLayout.getState().byKey === same, '没变化不重写')
  writePaneLayout(usePaneLayout.getState().byKey)
  ok(readPaneLayout()[a].panelWidth === 420 && readPaneLayout()[b].bar === false && readPaneLayout()[b].barOver === true, '重开应用后还在')
  memory.set(PANE_LAYOUT_KEY, '{坏了')
  ok(Object.keys(readPaneLayout()).length === 0, '存档坏了当作没存过')
  ok(Object.keys(sanitizePaneLayout({ version: 2, byKey: { x: { bar: true } } })).length === 0, '不认识的版本不读')
  const cleaned = sanitizePaneLayout({ version: 1, byKey: { x: { bar: 'yes', panelWidth: -3, barWidth: 9e9, dockLeft: 300.4 } } })
  ok(JSON.stringify(cleaned) === '{"x":{"dockLeft":300}}', '坏的字段丢掉、好的留下', JSON.stringify(cleaned))
  for (let i = 0; i < PANE_LAYOUT_LIMIT + 5; i += 1) usePaneLayout.getState().patch(`s:${i}`, { bar: true })
  ok(Object.keys(usePaneLayout.getState().byKey).length === PANE_LAYOUT_LIMIT && !usePaneLayout.getState().byKey[a] && usePaneLayout.getState().byKey[`s:${PANE_LAYOUT_LIMIT + 4}`], '记录有上限，先丢最早的')

  // 宽度不够时怎么放
  ok(!paneBarLayout({ lane: 616, on: undefined, onByDefault: true, width: 260 }).fits, '默认打开的会话栏不挤对话')
  ok(paneBarLayout({ lane: 616, on: true, onByDefault: true, width: 260 }).fits, '自己点开的，对话可以再窄一点')
  ok(paneBarLayout({ lane: 900, on: undefined, onByDefault: true, width: 260 }).fits, '够宽时默认就露出来')
  ok(paneBarLayout({ lane: 900, on: undefined, onByDefault: false, width: 260 }).on === false, '没点过就跟外观里的设置走')
  ok(!paneBarLayout({ lane: 420, on: true, onByDefault: true, width: 260 }).fits, '再窄就放不下')
  ok(defaultPanePanelWidth(616, 720) === 308 && defaultPanePanelWidth(400, 720) === PANE_PANEL_WIDTH_MIN && defaultPanePanelWidth(2000, 720) === 720, '第一次打开占一半，不小于下限、不超过整窗时的宽度')

  // 没有焦点的一格里点文件、链接：先把焦点移过去
  let focused = 0
  focusInteractedTile()
  ok(focused === 0, '平时点击不移动焦点')
  noteTileInteraction(() => { focused += 1 })
  focusInteractedTile()
  focusInteractedTile()
  ok(focused === 1, '同一次点击只移一次焦点')
  noteTileInteraction(() => { focused += 1 })
  await new Promise((done) => setTimeout(done, 5))
  focusInteractedTile()
  ok(focused === 1, '点击过去之后不再算数')

  // 每格看到的始终是自己的会话
  const session = (id) => ({ sessionId: id, sessionFile: `/s/${id}.jsonl`, cwd: `/p/${id}` })
  const runtime = (id) => ({ session: session(id), stats: { id }, queue: { steering: [], followUp: [] }, messages: [{ id: `m-${id}`, role: 'user', text: id }], todos: [], todoHistory: [], uiRequests: [], statuses: {}, widgets: {}, widgetPlacements: {} })
  const shown = (id, others = {}) => ({
    ...runtime(id),
    runTail: null, peekedPath: null, peekedSessionId: null, peekNote: null, switchLoading: false, pendingActivation: null,
    activeRunnerId: `r-${id}`,
    runners: [{ runId: 'r-a', sessionId: 'a', sessionFile: '/s/a.jsonl' }, { runId: 'r-b', sessionId: 'b', sessionFile: '/s/b.jsonl' }],
    sessions: [],
    sessionRuntimes: { a: runtime('a'), b: runtime('b') },
    browserState: { open: true, url: `https://${id}.test/`, sessionId: id },
    browserStates: { a: { open: true, url: 'https://a.test/', sessionId: 'a' }, b: { open: true, url: 'https://b.test/', sessionId: 'b' } },
    ...others
  })
  const left = createSessionScope({ sessionId: 'a', path: '/s/a.jsonl' })
  const right = createSessionScope({ sessionId: 'b', path: '/s/b.jsonl' })
  const onLeft = shown('a')
  ok(left.project(onLeft).session.sessionId === 'a' && right.project(onLeft).session.sessionId === 'b', '焦点在左边：两格各看各的会话')
  ok(right.project(onLeft).browserState.url === 'https://b.test/' && left.project(onLeft).browserState.url === 'https://a.test/', '两格各看各的网页')
  ok(right.project(onLeft).pendingActivation === null && right.project(onLeft).peekedSessionId === null, '有自己进程的会话，没有焦点也算激活，终端和浏览器照常能用')
  const onRight = shown('b')
  const after = left.project(onRight)
  ok(after.session.sessionId === 'a' && after.messages[0].text === 'a' && after.activeRunnerId === 'r-a' && after.stats.id === 'a', '焦点换到右边：左边看到的还是原来的')
  ok(left.project(onRight) === after, '同一份状态不重复算')
  const asleep = shown('a', { runners: [{ runId: 'r-a', sessionId: 'a', sessionFile: '/s/a.jsonl' }] })
  const cold = createSessionScope({ sessionId: 'b', path: '/s/b.jsonl' }).project(asleep)
  ok(cold.session === null && cold.pendingActivation?.sessionId === 'b' && cold.peekedSessionId === 'b', '没有进程的会话仍要先激活，和不分屏时一样')

  // 主进程：两边的网页同时显示
  const source = await readFile('src/main/browser.ts', 'utf8')
  const ast = ts.createSourceFile('browser.ts', source, ts.ScriptTarget.Latest, true)
  const methods = new Map()
  for (const node of ast.statements) if (ts.isClassDeclaration(node)) for (const member of node.members) if (ts.isMethodDeclaration(member)) methods.set(member.name.getText(ast), member.getText(ast))
  const names = ['showOnlyOwnedView', 'hideOwnedViews', 'setViewVisible', 'setBounds', 'surfaceOf', 'surfaceFor', 'shownTab', 'resetPaneSurfaces']
  const js = ts.transpileModule(`class Harness { ${names.map((name) => methods.get(name)).join('\n')} }`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  const Harness = new Function('ownedViewVisible', `${js}; return Harness`)((active, id, requested) => requested && active === id)
  const host = new Harness()
  const tab = (id, sessionId) => ({ id, sessionId, visible: null, view: { setVisible(value) { host.tabs.get(id).visible = value } } })
  Object.assign(host, {
    activeMode: 'embedded', viewerSessionId: 'a', focusSessionId: 'a', activeTabId: 'a1', external: null,
    sharedSurface: { bounds: null, visible: false }, ownSurfaces: new Map(),
    tabs: new Map([['a1', tab('a1', 'a')], ['a2', tab('a2', 'a')], ['b1', tab('b1', 'b')]]),
    activeBySession: new Map([['a', 'a1'], ['b', 'b1']]),
    getWindow: () => null, placed: [], placeTab(t) { host.placed.push(t.id) }
  })
  const visible = () => [...host.tabs.values()].filter((t) => t.visible).map((t) => t.id).join()
  host.setBounds({ x: 10, y: 10, width: 300, height: 500 }, 'a')
  host.setBounds({ x: 700, y: 10, width: 300, height: 500 }, 'b')
  host.setViewVisible(true, 'a')
  host.setViewVisible(true, 'b')
  ok(visible() === 'a1,b1', '分屏两边的网页同时显示，每边只露自己选中的标签', visible())
  ok(host.ownSurfaces.get('a').bounds.x === 10 && host.ownSurfaces.get('b').bounds.x === 700, '位置各记各的')
  host.viewerSessionId = host.focusSessionId = 'b'
  host.activeTabId = 'b1'
  host.showOnlyOwnedView('b1')
  ok(visible() === 'a1,b1', '焦点换到右边，左边的网页还在')
  host.setViewVisible(false, 'b')
  ok(visible() === 'a1', '关掉右边的，只收右边')
  host.setBounds({ x: 50, y: 10, width: 700, height: 500 })
  host.setViewVisible(true)
  host.setViewVisible(false, 'a')
  ok(visible() === 'b1' && !host.ownSurfaces.has('b'), '关掉分屏后回到整窗那一块')
  host.setViewVisible(true, 'a')
  host.resetPaneSurfaces()
  ok(host.ownSurfaces.size === 0 && visible() === 'b1', '页面重新加载时先收掉分屏里的网页')
})
