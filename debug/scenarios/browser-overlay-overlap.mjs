import { createServer } from 'node:http'

export const meta = { description: '浏览器打开时：不压到网页视口的菜单不冻结原生视图，压到视口的菜单照旧换成截图；不调用真实模型' }

export default async function run({ cdp, check, waitFor, sleep, shot, newSession, box }) {
  const ev = (expr) => cdp.evaluate(expr)
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end('<!doctype html><title>overlay-page</title><body style="font:32px sans-serif;background:#eef">live page</body>')
  })
  const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
  const addMenu = (id, side) => ev(`(() => {
    const vp = document.querySelector('.v3-browser__viewport').getBoundingClientRect()
    const el = document.createElement('div')
    el.id = '${id}'
    el.setAttribute('role', 'menu')
    const left = ${side === 'over' ? 'vp.left + 40' : '20'}
    el.style.cssText = 'position:fixed;top:' + (vp.top + 40) + 'px;left:' + left + 'px;width:160px;height:120px;background:#c33;z-index:9999'
    document.body.appendChild(el)
    return left + 160 <= vp.left
  })()`)
  const native = 'window.__yanStore.getState().browserNativeVisible'
  try {
    await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1500, height: 900, deviceScaleFactor: 1, mobile: false })
    await ev(`window.__yanStore.getState().patchSettings({ theme: 'dark', lang: 'zh-CN', rightPanelOpen: false })`)
    await newSession(box.project)
    await ev(`window.__yanStore.getState().openLink(${JSON.stringify(`http://127.0.0.1:${port}/`)}); 0`)
    await waitFor(`window.__yanStore.getState().browserState.title === 'overlay-page' && ${native} === true`, 20000, 100)

    check('测试菜单确实在网页视口左侧、不相交', await addMenu('far-menu', 'far'))
    await sleep(400)
    check('不压到视口的菜单不冻结浏览器', await ev(`${native} === true && !window.__yanStore.getState().browserCover`))
    await shot('overlay-far-live')

    await addMenu('over-menu', 'over')
    await waitFor(`${native} === false`, 3000, 50)
    check('压到视口的菜单仍换成截图', true)
    await shot('overlay-over-cover')

    await ev(`document.getElementById('over-menu').remove(); document.getElementById('far-menu').remove()`)
    await waitFor(`${native} === true`, 3000, 50)
    check('菜单移除后恢复原生视图', true)
  } finally {
    server.closeAllConnections?.()
    server.close()
  }
}
