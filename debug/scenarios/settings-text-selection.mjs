import { click, press, rect, typeText } from '../lib/review-kit.mjs'

export const meta = { description: '设置导航和静态标题不可拖选；搜索、数值编辑和聊天正文保持原有选区' }

export default async function run({ cdp, newSession, waitFor, check, shot }) {
  const ev = (code) => cdp.evaluate(code)
  const get = (selector) => `document.querySelector(${JSON.stringify(selector)})`
  const selection = () => ev("getSelection()?.toString().trim() ?? ''")
  const point = (selector, end = false) => ev(`(() => {
    const el = ${get(selector)}
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    const nodes = []
    while (walker.nextNode()) if (walker.currentNode.nodeValue.trim()) nodes.push(walker.currentNode)
    const node = nodes.at(${end ? '-1' : '0'})
    const offset = ${end ? 'node.nodeValue.trimEnd().length - 1' : 'node.nodeValue.search(/\\S/)'}
    const range = document.createRange()
    range.setStart(node, offset)
    range.setEnd(node, offset + 1)
    const r = range.getBoundingClientRect()
    const x = ${end ? 'r.right - 0.5' : 'r.left + 0.5'}
    const y = (r.top + r.bottom) / 2
    return { x, y, hit: el.contains(document.elementFromPoint(x, y)) }
  })()`)
  const drag = async (a, b) => {
    await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y })
    await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, x: a.x, y: a.y })
    for (let i = 1; i <= 6; i++) {
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'left', buttons: 1, x: a.x + (b.x - a.x) * i / 6, y: a.y + (b.y - a.y) * i / 6 })
    }
    await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x: b.x, y: b.y })
  }
  const dragText = async (from, to = from) => {
    await ev('getSelection().removeAllRanges()')
    const a = await point(from)
    const b = await point(to, true)
    if (!a.hit || !b.hit) throw new Error(`拖选端点不可见：${from} → ${to}`)
    await drag(a, b)
    return selection()
  }

  await newSession()
  await ev(`window.__yanStore.getState().patchSettings({ theme: 'light', lang: 'zh-CN', promptSuggestions: false })`)
  await ev(`window.__yanStore.getState().openSettings('session')`)
  const row = '[data-setting-id="session-compact-at"]'
  const label = `${row} .ui-setting-row__label`
  const search = '.ui-settings-search__input'
  const nav = '.ui-settings-nav__title'
  const navEnd = '[data-testid="v3-settings-nav-notifications"] .ui-settings-nav__label'
  await waitFor(`!!${get(label)} && !!${get(navEnd)} && !${get(label)}.closest('[inert]')`)
  const navSelection = await dragText(nav, navEnd)
  check('从分组标题拖过桌面导航不产生选区', navSelection === '', navSelection)
  await shot('settings-navigation-no-selection')
  const labelSelection = await dragText(label)
  check('自动压缩上限的静态标签不可拖选', labelSelection === '', labelSelection)
  const description = await dragText('[data-testid="v3-context-settings"] .ui-setting-section__desc')
  check('设置说明仍可选中复制', description.includes('所有会话'), description)

  await click(cdp, search)
  await typeText(cdp, '压缩')
  await waitFor(`${get(search)}?.value === '压缩'`)
  const r = await rect(cdp, search)
  const start = { x: r.x - r.w / 2 + 1, y: r.y }
  await drag(start, { x: start.x + 42, y: start.y })
  const searchSelected = await ev(`(() => { const el=${get(search)}; return el.value.slice(el.selectionStart, el.selectionEnd) })()`)
  check('搜索框内可用鼠标选中文字', searchSelected === '压缩', searchSelected)
  await press(cdp, 'Backspace')

  const edit = '[data-testid="v3-ctx-compact-edit"]'
  const numeric = '[data-testid="v3-ctx-compact-input"] input'
  await click(cdp, edit)
  await waitFor(`document.activeElement === ${get(numeric)}`)
  const numericSelected = await ev(`(() => { const el=${get(numeric)}; return el.value.slice(el.selectionStart, el.selectionEnd) })()`)
  check('可编辑数值进入输入框后仍全选', numericSelected === '400k', numericSelected)
  await press(cdp, 'Escape')

  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 640, height: 800, deviceScaleFactor: 1, mobile: false })
  const narrowTab = '.ui-settings-tabs .ui-settings-tab'
  await waitFor(`!!${get(narrowTab)}`)
  const narrowSelection = await dragText(narrowTab, `${narrowTab}:nth-child(3)`)
  check('窄窗页签拖选不产生选区', narrowSelection === '' && await ev(`getComputedStyle(${get(narrowTab)}).userSelect === 'none'`), narrowSelection)
  await shot('settings-tabs-no-selection-narrow')

  await ev(`window.__yanStore.getState().closeSettings()`)
  await cdp.call('Emulation.clearDeviceMetricsOverride')
  await ev(`window.__yanStore.setState({messages:[{id:'selection-user',role:'user',text:'测试文字选择'},{id:'selection-answer',role:'assistant',text:'聊天正文仍可正常复制'}]})`)
  const answer = '[data-turn-id="selection-answer"] .v3-prose p'
  await waitFor(`!!${get(answer)} && !${get('.ui-settings')}`)
  const answerSelection = await dragText(answer)
  check('聊天正文仍可用鼠标选中', answerSelection === '聊天正文仍可正常复制', answerSelection)
}
