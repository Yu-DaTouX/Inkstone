export const meta = { description: '提问停靠区与输入框衔接：输入框顶角外侧由停靠区底面填满，截图停靠区下沿，不调用模型' }

export default async function run({ cdp, box, waitFor, check, report, sleep, newSession, shot }) {
  const ev = (expr) => cdp.evaluate(expr)
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1100, height: 760, deviceScaleFactor: 2, mobile: false })
  await newSession(box.projects[0] ?? box.project)
  await ev(`window.__yanStore.getState().send('QUESTION 选一个')`)
  await waitFor(`!!document.querySelector('[data-ask-dock]')`, 30000, 50)
  await sleep(900)
  const geo = await ev(`(() => {
    const r = (el) => { const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, bottom: b.bottom } }
    const dock = document.querySelector('[data-ask-dock]')
    const main = document.querySelector('.t3-frame__form .t3-composer-main')
    const form = document.querySelector('.t3-frame__form')
    return { dock: r(dock), main: r(main), form: r(form), trayBg: getComputedStyle(form, '::before').backgroundImage, mainBg: getComputedStyle(main).backgroundColor }
  })()`)
  report.geo = geo
  check('停靠区与输入框左右对齐', Math.abs(geo.dock.x - geo.main.x) < 1 && Math.abs(geo.dock.w - geo.main.w) < 1, geo)
  check('底面铺满整个托盘（含输入框顶角外侧）', geo.trayBg.startsWith('linear-gradient'), geo.trayBg.slice(0, 80))
  check('输入框自带表面', geo.mainBg !== 'rgba(0, 0, 0, 0)', geo.mainBg)
  await shot('ask-dock-corners')
  await ev(`document.documentElement.dataset.theme = 'light'`)
  await sleep(300)
  await shot('ask-dock-corners-light')
}
