import { mkdirSync } from 'node:fs'
import { evidenceDir } from '../lib/env.mjs'

export const meta = { description: '消息内图表滑块：流式出现、键盘与鼠标联动、比例尺固定、深浅主题窄屏截图' }

export default async function run({ cdp, fake, newSession, turn, waitFor, check, log, sleep }) {
  const dir = evidenceDir('2026-12-01-visual-chart-slider')
  mkdirSync(dir, { recursive: true })
  log('截图目录', dir)
  const chart = 'document.querySelector(".v3-visual-chart:has(.v3-visual-chart-slider)")'
  const pending = 'document.querySelector(".v3-msg.assistant:last-of-type .v3-visual-pending")'
  const input = `${chart}?.querySelector('input[type=range]')`
  const bar = `${chart}?.querySelector('.v3-visual-hbar')`
  const read = () => cdp.evaluate(`({ value: ${input}?.value, text: ${chart}?.innerText, width: parseFloat(${bar}?.style.width), running: window.__yanStore.getState().session.isAgentRunning })`)
  const key = async (key) => {
    await cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key })
    await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key })
  }
  await newSession()
  await cdp.evaluate('window.__yanStore.getState().patchSettings({ theme: "light", lang: "zh-CN" })')
  await turn('VISUALGALLERY VGONLY=chart-slider,chart-stacked CHUNK8 GAP75', {
    during: async () => {
      await waitFor(`!!${pending}`)
      check('半截数据使用占位，不挂载滑块', !await cdp.evaluate(`!!${input}`))
      await waitFor(`${input}?.value === '4'`)
      const initial = await read()
      check('回复还在生成时已显示初始值与合计', initial.running && initial.text.includes('1320 克'), initial)
      await cdp.evaluate(`${input}.focus({ preventScroll: true })`)
      await key('ArrowRight')
      await waitFor(`${input}?.value === '5'`, 4000)
      const updated = await read()
      check('生成期间按方向键更新合计与柱宽', updated.running && updated.text.includes('1650 克') && Math.abs(updated.width / initial.width - 1.25) < 0.01, updated)
    }
  })
  const settled = await read()
  check('回复完成后保留用户所选档位', settled.value === '5' && settled.text.includes('1650 克'), settled)
  check('同一条回复里的普通图表仍照常渲染', await cdp.evaluate('document.querySelectorAll(".v3-visual-chart").length === 2'))
  await cdp.evaluate(`${chart}.scrollIntoView({ block: 'center' })`)
  await sleep(300)
  await cdp.shot('聚餐备料-浅色-5人', dir)

  const track = await cdp.evaluate(`(() => { const r = ${chart}.querySelector('.ui-slider__track').getBoundingClientRect(); return { x: r.x, y: r.y + r.height / 2, w: r.width } })()`)
  const start = track.x + track.w * 4 / 11
  const end = track.x + track.w
  await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: start, y: track.y, button: 'left', clickCount: 1 })
  await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: end, y: track.y, buttons: 1 })
  await waitFor(`${input}?.value === '12'`, 4000)
  const dragged = await read()
  await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: end, y: track.y, button: 'left', clickCount: 1 })
  check('鼠标拖动未松手时已联动重算', dragged.text.includes('3960 克') && Math.abs(dragged.width / settled.width - 12 / 5) < 0.01, dragged)
  await sleep(300)
  const requests = fake.requests.map(({ text, tools }) => ({ text, tools }))
  const chatRequests = requests.filter(({ text, tools }) => tools !== 0 || !text.startsWith('下面是一段对话的节选。给这段对话起一个标题。'))
  check('除首轮自动标题外，调整未发起额外模型请求', chatRequests.length === 1 && chatRequests[0].text.startsWith('VISUALGALLERY'), requests)

  await cdp.evaluate('window.__yanStore.getState().patchSettings({ theme: "dark" })')
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 640, height: 790, deviceScaleFactor: 1, mobile: false })
  await cdp.evaluate(`${chart}.scrollIntoView({ block: 'center' })`)
  await sleep(450)
  const layout = await cdp.evaluate(`(() => { const node = ${chart}; const r = node.getBoundingClientRect(); return { left: r.left, right: r.right, width: innerWidth, client: node.clientWidth, scroll: node.scrollWidth } })()`)
  check('窄窗中图表和滑块未横向溢出', layout.left >= 0 && layout.right <= layout.width && layout.scroll <= layout.client, layout)
  await cdp.shot('聚餐备料-深色窄窗-12人', dir)
}
