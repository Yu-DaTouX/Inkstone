import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const meta = { demo: true, description: 'GitHub 侧栏身份、助手称呼开关、主会话请求、主题与窄屏' }

export default async function run({ cdp, fake, box, check, waitFor, turn, sleep, shot }) {
  const requests = []
  fake.server.prependListener('request', (req) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      try {
        const json = JSON.parse(body)
        const input = json.input ?? []
        const instructions = [json.instructions ?? '', ...input.filter((item) => item.role === 'system' || item.role === 'developer').map((item) => typeof item.content === 'string' ? item.content : (item.content ?? []).map((part) => part.text ?? '').join('\n'))].join('\n')
        requests.push({ instructions, input, tools: json.tools ?? [] })
      } catch {}
    })
  })
  const patch = (value) => cdp.evaluate(`window.__yanStore.getState().patchSettings(${JSON.stringify(value)})`)
  const inputSelector = '[data-testid="v3-session-user-address"] input'
  const switchSelector = '[data-testid="v3-session-user-address-enabled"] [role="switch"]'
  const sidebarName = 'document.querySelector(".t3-sidebar-user__name")?.textContent'
  const sidebarAvatar = 'document.querySelector(".t3-sidebar-user__avatar img")'
  const refreshAccount = () => cdp.evaluate('window.dispatchEvent(new Event("focus"))')
  const enterName = async (name) => {
    await cdp.evaluate(`(() => { const input = document.querySelector(${JSON.stringify(inputSelector)}); input.focus(); input.select() })()`)
    if (name) await cdp.call('Input.insertText', { text: name })
    else {
      await cdp.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
      await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
    }
    await cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter' })
    await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter' })
    await waitFor(`s.settings?.profile?.name === ${JSON.stringify(name)}`, 5000)
  }
  const promptFor = (marker) => requests.findLast((req) => req.tools.length > 0 && JSON.stringify(req.input).includes(marker))?.instructions ?? ''
  await patch({ theme: 'dark', lang: 'zh-CN', subagentNotify: false })
  await waitFor(`${sidebarName} === "demo-developer"`, 8000)
  check('未设置手动称呼时显示 GitHub 用户名', await cdp.evaluate(`${sidebarName} === "demo-developer"`))
  const avatarUrl = 'https://avatars.githubusercontent.com/u/123?v=4'
  await cdp.call('Fetch.enable', { patterns: [{ urlPattern: 'https://avatars.githubusercontent.com/*' }] })
  const ghState = JSON.parse(readFileSync(box.demo.stateFile, 'utf8'))
  ghState.viewer.avatar_url = avatarUrl
  writeFileSync(box.demo.stateFile, JSON.stringify(ghState))
  await refreshAccount()
  let avatarRequest
  for (let i = 0; i < 80 && !avatarRequest; i++) {
    await sleep(100)
    avatarRequest = cdp.events.find((event) => event.method === 'Fetch.requestPaused' && event.params.request.url === avatarUrl)
  }
  if (!avatarRequest) throw new Error('没有收到 GitHub 头像图片请求')
  const avatarSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="royalblue"/><circle cx="20" cy="15" r="7" fill="white"/><ellipse cx="20" cy="35" rx="13" ry="9" fill="white"/></svg>'
  await cdp.call('Fetch.fulfillRequest', { requestId: avatarRequest.params.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'image/svg+xml' }], body: Buffer.from(avatarSvg).toString('base64') })
  await waitFor(`${sidebarAvatar}?.naturalWidth > 0`, 5000)
  check('侧栏成功加载 GitHub 头像', await cdp.evaluate(`${sidebarAvatar}?.naturalWidth === 40`))
  await shot('sidebar-github-avatar-dark')
  await cdp.evaluate('window.__yanStore.getState().openSettings("session")')
  await sleep(700)
  await cdp.evaluate(`document.querySelector(${JSON.stringify(inputSelector)}).scrollIntoView({ block: 'center' })`)
  await enterName('小砚')
  const persisted = JSON.parse(readFileSync(join(box.dataDir, 'desktop.json'), 'utf8'))
  check('输入后 Enter 保存到 desktop.json', persisted.profile?.name === '小砚')
  check('手动称呼优先，头像仍来自 GitHub', await cdp.evaluate(`${sidebarName} === "小砚" && ${sidebarAvatar}?.src === ${JSON.stringify(avatarUrl)}`))
  await shot('user-address-dark')
  await cdp.evaluate('window.__yanStore.getState().closeSettings()')
  await turn('address-main-first')
  check('主会话请求包含设置称呼', promptFor('address-main-first').includes('"小砚"'))
  await patch({ profile: { ...persisted.profile, name: 'Alice' } })
  await turn('address-main-renamed')
  check('现有主会话下一轮使用新名且移除旧名', promptFor('address-main-renamed').includes('"Alice"') && !promptFor('address-main-renamed').includes('"小砚"'))
  await cdp.evaluate('window.__yanStore.getState().openSettings("session")')
  await sleep(500)
  await cdp.evaluate(`document.querySelector(${JSON.stringify(switchSelector)}).click()`)
  await waitFor('s.settings?.userAddressEnabled === false', 5000)
  const disabled = JSON.parse(readFileSync(join(box.dataDir, 'desktop.json'), 'utf8'))
  check('关闭开关会落盘且保留手动称呼', disabled.userAddressEnabled === false && disabled.profile?.name === 'Alice')
  check('关闭助手称呼不改变侧栏姓名和头像', await cdp.evaluate(`${sidebarName} === "Alice" && ${sidebarAvatar}?.src === ${JSON.stringify(avatarUrl)}`))
  await cdp.evaluate('window.__yanStore.getState().closeSettings()')
  await turn('address-main-disabled')
  check('关闭后下一轮不再注入称呼', promptFor('address-main-disabled').length > 0 && !promptFor('address-main-disabled').includes('preferred form of address'))
  await cdp.evaluate('window.__yanStore.getState().openSettings("session")')
  await sleep(500)
  await cdp.evaluate(`document.querySelector(${JSON.stringify(switchSelector)}).click()`)
  await waitFor('s.settings?.userAddressEnabled !== false', 5000)
  await cdp.evaluate('window.__yanStore.getState().closeSettings()')
  await turn('address-main-reenabled')
  check('重新打开开关后，下轮恢复原称呼', promptFor('address-main-reenabled').includes('"Alice"'))
  await cdp.evaluate('window.__yanStore.getState().openSettings("session")')
  await sleep(500)
  await cdp.evaluate(`document.querySelector(${JSON.stringify(inputSelector)}).scrollIntoView({ block: 'center' })`)
  await enterName('')
  check('清空手动称呼后恢复显示 GitHub 用户名', await cdp.evaluate(`${sidebarName} === "demo-developer"`))
  await cdp.evaluate(`${sidebarAvatar}.dispatchEvent(new Event("error"))`)
  await waitFor(`${sidebarAvatar} === null`, 3000)
  check('头像加载失败后显示文字徽标', await cdp.evaluate('document.querySelector(".t3-sidebar-user__avatar")?.textContent === "D"'))
  writeFileSync(`${box.demo.stateFile}.control.json`, JSON.stringify({ failure: 'api.GET:auth' }))
  await refreshAccount()
  await waitFor(`${sidebarName} === "本机"`, 5000)
  check('GitHub 退出登录后回退到本机', await cdp.evaluate(`${sidebarName} === "本机"`))
  await cdp.call('Fetch.disable')
  await cdp.evaluate('window.__yanStore.getState().closeSettings()')
  await turn('address-main-cleared')
  check('清空后主会话不再注入称呼', promptFor('address-main-cleared').length > 0 && !promptFor('address-main-cleared').includes('preferred form of address'))
  await patch({ theme: 'light', lang: 'en-US', profile: { ...persisted.profile, name: 'Alice' } })
  await cdp.evaluate('window.__yanStore.getState().openSettings("session")')
  await sleep(600)
  await cdp.evaluate(`document.querySelector(${JSON.stringify(inputSelector)}).scrollIntoView({ block: 'center' })`)
  await shot('user-address-light-english')
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 780, height: 820, deviceScaleFactor: 1, mobile: false })
  await sleep(400)
  await cdp.evaluate(`document.querySelector(${JSON.stringify(inputSelector)}).scrollIntoView({ block: 'center' })`)
  const fits = await cdp.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(inputSelector)}); const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && el.value === 'Alice' })()`)
  check('780px 窄屏输入框可读可用', fits)
  await shot('user-address-narrow-english')
  await cdp.call('Emulation.clearDeviceMetricsOverride')
}
