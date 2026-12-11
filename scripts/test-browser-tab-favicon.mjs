import { readFile } from 'node:fs/promises'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { tabFaviconCandidates, decodeImageDataUrl, createTabFaviconLoader } = await compile('src/main/browser/tab-favicon.ts', { external: ['electron'] })
  const png = 'data:image/png;base64,cG5n'
  const image = (body = 'png', contentType = 'image/png') => ({ ok: true, contentType, body: new TextEncoder().encode(body) })

  const candidates = tabFaviconCandidates(['https://zh.wikipedia.org/static/favicon/wikipedia.ico', 'javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,<b>x</b>', 'https://zh.wikipedia.org/static/favicon/wikipedia.ico'], 'https://zh.wikipedia.org/wiki/Wikipedia')
  ok(candidates[0] === 'https://zh.wikipedia.org/static/favicon/wikipedia.ico', '页面声明的图标排在最前')
  ok(candidates.at(-1) === 'https://zh.wikipedia.org/favicon.ico', '最后兜底同源 /favicon.ico')
  ok(candidates.length === 2, '去重，并排除 javascript:、file: 和非图片 data:', JSON.stringify(candidates))
  ok(tabFaviconCandidates([], 'about:blank').length === 0, '空白页没有候选')
  ok(tabFaviconCandidates(['data:image/png;base64,cG5n'], 'http://localhost:5173/')[0] === 'data:image/png;base64,cG5n', '保留页面内嵌的图片 data:')

  ok(decodeImageDataUrl('data:image/svg+xml,%3Csvg%2F%3E')?.contentType === 'image/svg+xml', '解析 URL 编码的 SVG data:')
  ok(decodeImageDataUrl('data:text/html;base64,PGI+') === null, '拒绝非图片 data:')

  const calls = []
  const load = createTabFaviconLoader({ png: async (bytes) => (new TextDecoder().decode(bytes) === 'png' ? png : null) })
  const fetch = async (url) => {
    calls.push(url)
    if (url.endsWith('/missing.png')) return { ok: false, contentType: '', body: new Uint8Array() }
    if (url.endsWith('/page.html')) return image('<html>', 'text/html')
    return image()
  }
  ok(await load(['https://a.example/missing.png', 'https://a.example/page.html', 'https://a.example/favicon.ico'], fetch) === png, '依次尝试候选，跳过失败和 HTML 响应')
  ok(calls.length === 3, '三个候选各请求一次')
  ok(await load(['https://a.example/favicon.ico'], fetch) === png && calls.length === 3, '成功结果有缓存，不重复请求')
  await load(['https://a.example/missing.png'], fetch)
  ok(calls.filter((url) => url.endsWith('/missing.png')).length === 2, '失败不缓存，下次导航可重试')

  const svg = await load(['data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E'], fetch)
  ok(svg?.startsWith('data:image/svg+xml;base64,'), '内嵌 SVG 重新编码为 base64 图片数据')
  const entity = await load(['data:image/svg+xml,%3C!DOCTYPE%20svg%3E%3Csvg%2F%3E'], fetch)
  ok(entity === null, '拒绝带实体声明的 SVG')
  const huge = await load(['https://a.example/huge.png'], async () => ({ ok: true, contentType: 'image/png', body: new Uint8Array(300 * 1024) }))
  ok(huge === null, '超过 256KB 的图标不用')

  const source = await readFile('src/main/browser.ts', 'utf8')
  ok(source.includes("view.webContents.on('page-favicon-updated'"), '内置浏览器监听页面图标变化')
  ok(/tabs: state\.tabs\?\.map\(\(\{ favicon: _favicon, \.\.\.tab \}\) => tab\)/.test(source), '脚本拿到的标签列表不带图标数据')
  const pane = await readFile('src/renderer/src/features/browser/BrowserPane.tsx', 'utf8')
  ok(pane.includes('src={tab.favicon ?? null}') && !pane.includes("'/favicon.ico'"), '标签栏用主进程取到的图标，不再让界面直连站点')
})
