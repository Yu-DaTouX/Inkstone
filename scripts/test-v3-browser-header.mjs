import './lib/test-isolate.mjs'
import { withTestDir } from './lib/test-env.mjs'
import assert from 'node:assert/strict'

import { createRequire } from 'node:module'

import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { fillMissingExports } from './lib/stub-exports.mjs'

const ui = `
import React from 'react'
export function IconButton(props) {
  globalThis.__browserButtons[props['data-testid']] = props
  return <button aria-label={props['aria-label']} data-testid={props['data-testid']} disabled={props.isDisabled}>{props.children}</button>
}
export function Button(props) { globalThis.__browserButtons[props['data-testid']] = props; return <button data-testid={props['data-testid']}>{props.children}</button> }
export function EmptyState(props) { return <div role="status">{props.title}{props.action}</div> }
export function Notice(props) { return <div>{props.children}{props.action}</div> }
export function PanelTabList(props) {
  globalThis.__browserTabs = props
  return <div className={props.className} data-ui="tabs" role="tablist" aria-label={props.label}>{props.children}</div>
}
export function PanelTab(props) {
  globalThis.__browserTabItems[props.id] = props
  return <div role="tab" data-testid={props.testId} aria-selected={props.active ? 'true' : 'false'}>{props.label}</div>
}
export function Dialog(props) {
  return <div>{typeof props.children === 'function' ? props.children({ close: () => {} }) : props.children}</div>
}
export function CloseButton(props) { globalThis.__browserButtons[props['data-testid']] = props; return <button data-testid={props['data-testid']} /> }
export function InputGroup(props) { return <div>{props.children}</div> }
export function InputGroupAddon(props) { return <div>{props.children}</div> }
export function InputGroupInput(props) { return <input aria-label={props['aria-label']} data-testid={props['data-testid']} /> }
export function MiddleTruncate(props) { return <span data-testid={props['data-testid']}>{props.value}</span> }
export function Spinner() { return <span /> }
export function Avatar(props) { return <span className={props.className}>{props.name}</span> }
export function SiteIcon(props) { return <span className={props.className}>{props.name}</span> }
export function RailRow(props) {
  if (props['data-testid']) globalThis.__browserTabItems[props['data-testid']] = props
  return <li data-testid={props['data-testid']} data-selected={props.selected ? '1' : undefined}>{props.label}{props.action}</li>
}
export function TooltipTrigger(props) { return <>{props.children}</> }
export function Tooltip() { return null }
export function TooltipHint() { return null }
export function TextField(props) { return <div className={props.className}>{props.children}</div> }
export function Input(props) { return <input className={props.className} aria-label={props['aria-label']} data-testid={props['data-testid']} /> }
`
const stubs = new Map(Object.entries({
  'src/renderer/src/ui/index.ts': ui,
  'src/renderer/src/ui-coss/button.tsx': `
import React from 'react'
export function Button(props) { globalThis.__browserButtons[props['data-testid']] = props; return <button aria-label={props['aria-label']} data-testid={props['data-testid']} disabled={props.disabled}>{props.children}</button> }
`,
  'src/renderer/src/state/store.ts': 'export const useStore = (selector) => selector(globalThis.__browserStore)',
  'src/renderer/src/state/resource-owners.ts': `
export const resourceOwner = (resource) => globalThis.__browserOwners[resource];
export const claimResource = (resource, key) => { globalThis.__browserOwners[resource] = globalThis.__browserOwners[resource] ?? key; return globalThis.__browserOwners[resource]; };
export const releaseResource = (resource) => { delete globalThis.__browserOwners[resource]; };
`,
  'src/renderer/src/i18n/index.tsx': 'export const useT = () => (key) => key; export const useI18n = () => ({ lang: "zh-CN" })',
  'src/renderer/src/features/workbench/pane-chrome.tsx': `
export const usePaneChrome = () => globalThis.__browserChrome
export function PaneTitle({ children }) { globalThis.__browserTitle = children; return null }
export function usePaneSubTabs(value) { globalThis.__browserSubTabs = value }
`,
  'src/renderer/src/features/browser/use-browser-surface.ts': 'export const useBrowserBoundsSync = () => true; export const useBrowserSurfaceActive = () => {}; export const useBrowserOverlayBlocker = () => {}',
}).map(([path, contents]) => [resolve(process.cwd(), path), contents]))

await withTestDir('inkstone-browser-header-', async (dir) => {
  const outfile = join(dir, 'browser-header.cjs')
  await build({
    stdin: {
      contents: "export { BrowserPane } from './src/renderer/src/features/browser/BrowserPane'; export { renderToStaticMarkup } from 'react-dom/server'; export { createElement } from 'react'",
      resolveDir: process.cwd(),
      loader: 'tsx'
    },
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    loader: { '.css': 'empty' },
    logLevel: 'silent',
    plugins: [{
      name: 'browser-header-fixtures',
      setup(builder) {
        builder.onResolve({ filter: /^\./ }, (args) => {
          for (const extension of ['', '.ts', '.tsx', '/index.ts', '/index.tsx']) {
            const path = resolve(args.resolveDir, args.path + extension)
            if (stubs.has(path)) return { path, namespace: 'fixture' }
          }
        })
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, (args) => ({ contents: fillMissingExports(args.path, stubs.get(args.path)), loader: 'tsx', resolveDir: process.cwd() }))
      }
    }]
  })
  const { BrowserPane, renderToStaticMarkup, createElement } = createRequire(import.meta.url)(outfile)
  const calls = []
  globalThis.window = { yan: { browser: {
    newTab: () => calls.push('new'),
    switchTab: (id) => calls.push(`switch:${id}`),
    closeTab: (id) => calls.push(`close:${id}`),
    startLoginImport: async () => { calls.push('import'); return { id: 'fixture' } }
  } } }
  globalThis.__browserStore = {
    browserState: {
      open: true,
      url: 'https://example.com/',
      activeTabId: 'tab-a',
      tabs: [{ id: 'tab-a', title: 'Example' }, { id: 'tab-b', title: 'Second' }]
    },
    openBrowser: () => {}
  }
  globalThis.__browserOwners = { 'browser:workspace': 'session-a' }
  const owner = { key: 'session-a', active: true }
  function render(chrome, props = {}) {
    globalThis.__browserChrome = chrome
    globalThis.__browserTitle = null
    globalThis.__browserButtons = {}
    globalThis.__browserTabItems = {}
    globalThis.__browserSubTabs = undefined
    return renderToStaticMarkup(createElement(BrowserPane, { owner, ...props }))
  }

  let closedSelf = 0
  const column = render({ title: {}, close: () => closedSelf++ })
  assert.equal(globalThis.__browserTitle, null, '标签不再挂到面板标题槽，避免两层标签叠在一起')
  assert.doesNotMatch(column, /data-testid="browser-pane-tabs"/, '右栏里每个网页已是右栏标签，面板里不再画第二排')
  assert.match(column, /data-layout="horizontal"/, '浏览器仅保留横排布局')
  assert.match(column, /browser-pane-servers-menu/, '本机服务入口挪到地址栏一行')
  const pages = globalThis.__browserSubTabs
  assert.deepEqual(pages.items.map((item) => item.label), ['Example', 'Second'], '每个网页交给右栏标签条画')
  assert.equal(pages.active, 'tab-a', '当前网页对应选中的右栏标签')
  pages.actions.create()
  pages.actions.select('tab-b')
  pages.actions.close('tab-a')
  assert.deepEqual(calls, ['new', 'switch:tab-b', 'close:tab-a'], '右栏标签上新增、切换、关闭网页照常工作')
  assert.equal(closedSelf, 0, '还有别的网页时只关这一页')
  calls.length = 0

  const standalone = render(null)
  assert.match(standalone, /data-testid="browser-pane-tabs"/, '无标题槽的容器仍自带标签列')
  assert.match(standalone, /data-testid="browser-pane-tab-tab-a" aria-selected="true"/, '当前标签标为选中')
  globalThis.__browserButtons['browser-pane-new-tab'].onPress()
  globalThis.__browserTabItems['tab-b'].onSelect()
  globalThis.__browserTabItems['tab-a'].onClose()
  assert.deepEqual(calls, ['new', 'switch:tab-b', 'close:tab-a'], '自带标签列里新增、切换、关闭标签照常工作')

  globalThis.__browserStore.browserState = { ...globalThis.__browserStore.browserState, tabs: [{ id: 'tab-a', title: 'Example' }] }
  render({ title: {}, close: () => closedSelf++ })
  globalThis.__browserSubTabs.actions.close('tab-a')
  assert.equal(closedSelf, 1, '关掉最后一个网页时右栏的这个标签也一起关')
  globalThis.__browserStore.browserState = { ...globalThis.__browserStore.browserState, tabs: [{ id: 'tab-a', title: 'Example' }, { id: 'tab-b', title: 'Second' }] }
  const drivingOwner = { ...owner, sessionId: 'sid-a' }
  globalThis.__browserOwners = { 'browser:sid-a': 'old-key' }
  globalThis.__browserStore.browserState = { ...globalThis.__browserStore.browserState, agentSessionId: 'sid-a' }
  const driving = render({ title: {} }, { owner: drivingOwner })
  assert.match(driving, /browser-pane-address/, 'agent 正在本条会话里用浏览器时，即使归属键过期也显示网页，不说「归另一条会话」')
  assert.doesNotMatch(driving, /browser-pane-foreign/, '不再误判成别的会话占用')

  globalThis.__browserStore.browserState = { ...globalThis.__browserStore.browserState, agentSessionId: 'sid-b' }
  const otherDriven = render({ title: {} }, { owner: drivingOwner })
  assert.match(otherDriven, /browser-pane-foreign/, '别的会话在驱动时不抢过来，仍提示归另一条会话')

  globalThis.__browserStore.browserState = { ...globalThis.__browserStore.browserState, agentSessionId: undefined }
  globalThis.__browserOwners = { 'browser:sid-a': 'sid-a' }
  const adoptedBySessionId = render({ title: {} }, { owner: drivingOwner })
  assert.match(adoptedBySessionId, /browser-pane-address/, '归属键存成了会话 id 时也能对上本条会话')

  globalThis.__browserOwners = { 'browser:sid-b': 'session-b' }
  const alongside = render({ title: {} }, { owner: drivingOwner })
  assert.match(alongside, /browser-pane-address/, '别的会话开着自己的浏览器时，本条会话照样用自己的，不再提示归另一条会话')
  assert.equal(globalThis.__browserOwners['browser:sid-b'], 'session-b', '不改写别的会话的归属')

  globalThis.__browserOwners = { 'browser:workspace': 'session-a' }
  globalThis.__browserStore.browserState = { open: false, url: '', title: '', tabs: [] }
  const gate = render({ title: {} })
  assert.match(gate, /browser-pane-import/, '未打开时提供一键导入入口')
  const importButton = globalThis.__browserButtons['browser-pane-import']
  ;(importButton.onPress ?? importButton.onClick)()
  await Promise.resolve()
  assert.equal(calls.filter(call => call === 'import').length, 0, '点击后先弹确认，不直接启动导入')
  globalThis.__browserStore.browserState = {
    open: true,
    url: 'https://example.com/',
    activeTabId: 'tab-a',
    tabs: [{ id: 'tab-a', title: 'Example' }, { id: 'tab-b', title: 'Second' }]
  }

  globalThis.__browserOwners = { 'browser:workspace': 'session-a' }
  const inactive = render({ title: {} }, { owner: { ...owner, active: false } })
  assert.match(inactive, /browser-pane-inactive/)
  const before = calls.length
  globalThis.__browserTabItems['tab-b']?.onSelect()
  assert.equal(calls.length, before, '非活动会话里点标签不切换')
  console.log('test-v3-browser-header: 全部通过')
})
