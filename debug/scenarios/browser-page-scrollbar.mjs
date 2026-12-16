import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const meta = { description: '内置浏览器网页滚动条：没自定义滚动条的深色/浅色网页用 10px 半透明细条；网页自己定的 ::-webkit-scrollbar 与 scrollbar-color 照旧；仅回环夹具' }

const filler = '<p style="margin:16px 20px">Lorem ipsum dolor sit amet, consectetur adipiscing elit.</p>'.repeat(60)
const page = (name, head, bg, fg) => `<!doctype html><html><head><title>loading</title>${head}</head><body style="margin:0;background:${bg};color:${fg};font:16px system-ui"><div style="width:calc(100vw + 40px);padding:16px 20px;box-sizing:border-box">${name}：比视口宽一点的一行，用来出现横向滚动条</div>${filler}<script>setInterval(() => { const root = document.documentElement; document.title = 'sb:${name}:' + (innerWidth - root.clientWidth) + ':' + (innerHeight - root.clientHeight) }, 200)</script></body></html>`
const PAGES = {
  dark: page('dark', '', '#1c1c1c', '#ddd'),
  light: page('light', '', '#ffffff', '#222'),
  own: page('own', '<style>::-webkit-scrollbar{width:14px;height:14px}::-webkit-scrollbar-thumb{background:#e33}::-webkit-scrollbar-track{background:#333}</style>', '#222', '#ddd'),
  standard: page('standard', '<style>html{scrollbar-color:#3a3 #113}</style>', '#113', '#ddd')
}

export default async function run({ cdp, newSession, check, waitFor, runDir, sleep, log }) {
  const ev = (expr) => cdp.evaluate(expr)
  const server = createServer((request, response) => {
    const html = PAGES[String(request.url).slice(1)]
    response.writeHead(html ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' })
    response.end(html ?? '')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const base = `http://127.0.0.1:${server.address().port}/`
    await ev(`window.__yanStore.getState().patchSettings({ theme: 'dark', lang: 'zh-CN', rightPanelOpen: true })`)
    await newSession()
    const gutters = {}
    const bottoms = {}
    for (const name of Object.keys(PAGES)) {
      if (name === 'dark') await ev(`window.__yanStore.getState().openBrowser(${JSON.stringify(base + name)})`)
      else await ev(`window.yan.browser.navigate(${JSON.stringify(base + name)})`)
      await waitFor(`s.browserState.title?.startsWith(${JSON.stringify(`sb:${name}:`)})`, 20000, 100)
      await sleep(1500)
      const [, , side, bottom] = (await ev('window.__yanStore.getState().browserState.title')).split(':').map(Number)
      gutters[name] = side
      bottoms[name] = bottom
      const image = await ev('window.yan.browser.snapshot()')
      if (image) writeFileSync(join(runDir, `${name}.jpg`), Buffer.from(image.split(',')[1], 'base64'))
    }
    log('竖条占宽', gutters, '横条占高', bottoms)
    check('面板打开后横向溢出的网页有横条', bottoms.dark === 10 && bottoms.light === 10, JSON.stringify(bottoms))
    check('深色网页用 10px 细条', gutters.dark === 10, String(gutters.dark))
    check('浅色网页用 10px 细条', gutters.light === 10, String(gutters.light))
    check('网页自定义的 ::-webkit-scrollbar 照旧（14px）', gutters.own === 14, String(gutters.own))
    check('网页设了 scrollbar-color 时不套细条', gutters.standard !== 10 && gutters.standard > 0, String(gutters.standard))
  } finally {
    server.close()
  }
}
