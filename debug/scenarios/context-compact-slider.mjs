import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { click, press, rect, typeText } from '../lib/review-kit.mjs'

export const meta = { description: '上下文设置滑块：指针吸附、键盘微调、点击编辑、设置落盘和窄窗；假模型隔离' }

export default async function run({ cdp, box, newSession, waitFor, sleep, check, shot }) {
  const ev = (code) => cdp.evaluate(code)
  const slider = '[data-testid="v3-ctx-compact-slider"]'
  const track = '[data-testid="v3-ctx-compact-track"]'
  const value = '[data-testid="v3-ctx-compact-edit"]'
  const input = '[data-testid="v3-ctx-compact-input"] input'
  const row = '[data-setting-id="session-compact-at"]'
  const setting = 's.settings?.autoCompactTokens'
  const effective = `(${setting} ?? 400000)`
  const waitValue = (n) => waitFor(`${effective} === ${n} && document.querySelector('${value}')?.textContent.trim() === '${n / 1000}k'`)
  const diskValue = () => JSON.parse(readFileSync(join(box.dataDir, 'desktop.json'), 'utf8')).autoCompactTokens

  await newSession()
  await waitFor('s.session?.autoCompactionEnabled === true')
  await ev(`window.__yanStore.getState().patchSettings({ theme: 'dark', lang: 'zh-CN' })`)
  await ev(`window.__yanStore.getState().openSettings('session')`)
  await waitValue(400000)
  const stops = await ev(`[...document.querySelectorAll('${track} .settings-compact-limit__mark')].map(el=>el.textContent.trim())`)
  check('滑块显示四个吸附档位', stops.join() === '250k,400k,600k,800k', stops)
  check('每 50k 一个无文字小刻度', await ev(`document.querySelectorAll('${track} .settings-compact-limit__tick').length`) === 11)
  await shot('compaction-limit-dark')

  const tr = await rect(cdp, track)
  const thumb = await rect(cdp, `${track} .ui-slider__thumb`)
  const x = tr.x - tr.w / 2 + tr.w * (242000 - 100000) / 700000
  await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: thumb.x, y: tr.y, button: 'left', buttons: 1, clickCount: 1 })
  await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: tr.y, button: 'left', buttons: 1 })
  await waitFor(`document.querySelector('${value}')?.textContent.trim() === '250k'`)
  check('拖到 242k 附近吸附 250k，但松手前不写设置', await ev('window.__yanStore.getState().settings.autoCompactTokens === undefined'))
  check('拖动压缩上限时设置页不透视', await ev(`!document.querySelector('.ui-settings-modal[data-peek]')`))
  const x150 = tr.x - tr.w / 2 + tr.w * (146000 - 100000) / 700000
  await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x150, y: tr.y, button: 'left', buttons: 1 })
  await waitFor(`document.querySelector('${value}')?.textContent.trim() === '150k'`)
  check('拖到 146k 吸附 50k 小格 150k', true)
  await shot('compaction-limit-drag-minor')
  await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: tr.y, button: 'left', buttons: 1 })
  await waitFor(`document.querySelector('${value}')?.textContent.trim() === '250k'`)
  await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y: tr.y, button: 'left', clickCount: 1 })
  await waitValue(250000)
  check('松手后保存吸附值', diskValue() === 250000, diskValue())

  await ev(`document.querySelector('${slider} input').focus()`)
  await press(cdp, 'ArrowRight')
  await waitValue(251000)
  check('键盘可离开吸附点微调 1k', diskValue() === 251000, diskValue())

  await click(cdp, value)
  await waitFor(`document.activeElement.matches('${input}')`)
  await typeText(cdp, '999k')
  await press(cdp, 'Enter')
  check('越界输入提示错误且不覆盖保存值', diskValue() === 251000 && await ev(`document.querySelector('${row} [role="alert"]')?.textContent.includes('100k')`))
  await press(cdp, 'Escape')
  await waitValue(251000)
  check('Escape 取消编辑且不关闭设置页', await ev(`document.activeElement.matches('${value}') && window.__yanStore.getState().settingsOpen`))

  await click(cdp, value)
  await typeText(cdp, '407k')
  await press(cdp, 'Enter')
  await waitValue(407000)
  check('手动输入不吸附，自定义值经宿主保存并回读', diskValue() === 407000 && await ev('window.yan.getSettings().then(s => s.autoCompactTokens === 407000)'))

  await click(cdp, value)
  await typeText(cdp, '800000')
  await press(cdp, 'Enter')
  await waitValue(800000)
  check('保留高位设置并标出小窗口的实际触发点', await ev(`document.querySelector('${row}')?.textContent.includes('实际 ')`))

  await ev(`window.__yanStore.getState().patchSettings({ theme: 'light' })`)
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 640, height: 800, deviceScaleFactor: 1, mobile: false })
  await sleep(450)
  await click(cdp, value, { waitMs: 150 })
  check('浅色窄窗可编辑且设置内容不横向溢出', await ev(`(() => { const el=document.querySelector('.ui-settings__content'); return document.activeElement.matches('${input}') && el.scrollWidth <= el.clientWidth + 1 })()`))
  await shot('compaction-limit-edit-light-narrow')
  await press(cdp, 'Escape')
}
