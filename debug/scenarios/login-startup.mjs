import { mkdirSync } from 'node:fs'
import { basename } from 'node:path'
import { evidenceDir } from '../lib/env.mjs'

export const meta = { description: '开机自启：设置搜索可定位，开发版禁用且不写 Windows 启动项；验证深浅主题和窄窗' }

export default async function run({ cdp, waitFor, check, runDir }) {
  const ev = (expr) => cdp.evaluate(expr)
  const row = `document.querySelector('[data-setting-id="login-startup"]')`
  const search = `document.querySelector('[data-testid="settings-search"] input, input[data-testid="settings-search"]')`
  const hit = `document.querySelector('[data-testid="settings-hit-login-startup"]')`
  const patch = (settings) => ev(`window.__yanStore.getState().patchSettings(${JSON.stringify(settings)})`)
  const evidence = evidenceDir(basename(runDir))
  mkdirSync(evidence, { recursive: true })

  await patch({ lang: 'zh-CN', theme: 'dark', reduceMotion: true })
  await ev(`window.__yanStore.getState().openSettings('appearance')`)
  await waitFor(`!!${search}`)
  await ev(`${search}.focus()`)
  await cdp.call('Input.insertText', { text: '开机自启' })
  await waitFor(`!!${hit}`)
  await ev(`${hit}.click()`)
  await waitFor(`${row}?.getAttribute('data-flash') === '1'`)
  check('搜索可定位开机自启开关', await ev(`${row}.contains(document.activeElement)`))
  check('开发版不读取实际启动项', await ev('window.yan.loginStartup()') === null)
  await waitFor(`${row}?.textContent.includes('仅在 Windows 正式版')`)
  check('开发版显示关闭且不能切换', await ev(`(() => { const input = ${row}.querySelector('input'); return input.disabled && !input.checked })()`))
  await cdp.shot('login-startup-dark-zh', evidence)

  await patch({ lang: 'en-US', theme: 'light' })
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 640, height: 800, deviceScaleFactor: 1, mobile: false })
  await waitFor(`${row}?.textContent.includes('Launch at login')`)
  await ev(`${row}.scrollIntoView({ block: 'center' })`)
  check('浅色英文窄窗无横向溢出', await ev(`(() => { const el = document.querySelector('.ui-settings__content'); return el.scrollWidth <= el.clientWidth + 1 })()`))
  await cdp.shot('login-startup-light-en-narrow', evidence)
  await cdp.call('Emulation.clearDeviceMetricsOverride', {})
}
