import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { click, press, typeText } from '../lib/review-kit.mjs'

export const meta = { description: '文件面板在仅树、分栏和仅预览下各保留一个可用的搜索入口' }

export default async function run({ cdp, box, check, waitFor, shot }) {
  const ev = cdp.evaluate
  const panel = 'window.__yanRightPanel.getState()'
  const root = '[data-testid="v3-files"]'
  const input = '[data-testid="v3-files-search-input"] input'
  const file = '[data-testid="v3-files-row-manual.txt"]'
  const menu = '[data-testid="rp-menu-files"]'
  const action = '[role="menuitem"][data-key="files:search"]'
  const el = (selector) => `document.querySelector(${JSON.stringify(selector)})`
  const visible = (selector) => `!!${el(selector)}?.getClientRects().length`
  const layout = (tree, preview) => `${el(root)}?.dataset.tree === '${tree}' && ${el(root)}?.dataset.preview === '${preview}'`
  writeFileSync(join(box.project, 'manual.txt'), 'File panel fixture')
  await waitFor('!!s.settings && !!s.session?.sessionId')
  await ev(`window.__yanStore.getState().setUiScale(1)`)
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1660, height: 850, deviceScaleFactor: 1, mobile: false })
  await ev(`${panel}.setWidth(800); ${panel}.open({id:'files',kind:'files'})`)
  await waitFor(`${layout(1, 0)} && ${visible(file)}`)
  check('仅树视图只显示一个文件标题和一个搜索输入', await ev(`!!document.getElementById('rp-tab-files') && !${el('.v3-files-headtitle')} && !${el('[data-testid="v3-files-search-toggle"]')} && ${visible(input)}`))
  await shot('files-tree-only')
  await click(cdp, input)
  await typeText(cdp, 'manual.txt')
  await waitFor(`!!${el('.v3-files-result')}`)
  await press(cdp, 'Enter')
  await waitFor(`!!${el('[data-testid="v3-preview"]')}`)
  check('直接在唯一搜索输入里查找并用 Enter 打开文件', true)
  if (!await ev(layout(1, 1))) await click(cdp, '[data-testid="v3-files-tree-toggle"]')
  await waitFor(`${layout(1, 1)} && ${visible(input)}`)
  check('分栏保留预览内容和内联搜索', await ev(`!!${el('[data-testid="v3-preview"]')} && ${visible(input)}`))
  await click(cdp, menu)
  check('分栏菜单不再重复内联搜索', !await ev(`!!${el(action)}`))
  await press(cdp, 'Escape')
  await shot('files-split')
  await ev(`${panel}.setWidth(365)`)
  await waitFor(layout(0, 1))
  check('仅预览时内联搜索随树隐藏', !await ev(visible(input)))
  await click(cdp, menu)
  await waitFor(visible(action))
  await click(cdp, action)
  await waitFor(`${layout(1, 0)} && document.activeElement === ${el(input)}`)
  check('从仅预览菜单搜索可重新显示树并聚焦筛选', true)
}
