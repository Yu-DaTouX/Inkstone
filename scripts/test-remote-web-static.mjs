import './lib/test-isolate.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { connect } from 'node:net'
import { join } from 'node:path'
import { importTestBundle } from './lib/test-bundle.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const { RemoteServer } = await importTestBundle({
    stdin: { contents: `export { RemoteServer } from './src/main/remote-server'`, resolveDir: process.cwd(), loader: 'ts' }
  })

  await withTestDir('inkstone-web-static-', async (root) => {
    const staticDir = join(root, 'web')
    await mkdir(join(staticDir, 'assets'), { recursive: true })
    await writeFile(join(root, 'secret.txt'), 'TOP_SECRET', 'utf8')
    await writeFile(join(staticDir, 'index.html'), '<!doctype html><title>Inkstone</title>', 'utf8')
    await writeFile(join(staticDir, 'sw.js'), 'self.addEventListener("push", () => {})', 'utf8')
    await writeFile(join(staticDir, 'manifest.webmanifest'), '{"name":"Inkstone"}', 'utf8')
    await writeFile(join(staticDir, 'assets', 'app.deadbeef.js'), 'console.log(1)', 'utf8')
    await writeFile(join(staticDir, 'assets', 'own-AAAAAAAA.woff2'), 'web copy', 'utf8')
    const staticFontDir = join(root, 'desktop')
    await mkdir(staticFontDir)
    await writeFile(join(staticFontDir, 'own-AAAAAAAA.woff2'), 'desktop copy', 'utf8')
    await writeFile(join(staticFontDir, 'noto-BBBBBBBB.woff2'), 'desktop font', 'utf8')
    await writeFile(join(staticFontDir, 'index-CCCCCCCC.js'), 'DESKTOP_CODE', 'utf8')

    const server = new RemoteServer({
      host: '127.0.0.1',
      port: 0,
      staticDir,
      staticFontDir,
      handlers: {
        async snapshot() { return { sessions: [] } },
        async history() { return { ok: true, data: { messages: [] } } },
        async command() { return { ok: true } }
      }
    })
    await server.start()
    const base = `http://127.0.0.1:${server.info.port}`
    try {
      const home = await fetch(`${base}/`)
      ok(home.status === 200 && (await home.text()).includes('Inkstone'), 'GET / 伺服内置 index.html')
      ok(home.headers.get('x-content-type-options') === 'nosniff', '附带 nosniff 安全头')
      ok(home.headers.get('referrer-policy') === 'no-referrer', '附带 no-referrer 安全头')
      ok(home.headers.get('cache-control') === 'no-cache', 'HTML 入口不长缓存')

      const sw = await fetch(`${base}/sw.js`)
      ok(sw.status === 200 && (sw.headers.get('content-type') || '').includes('javascript'), 'sw.js MIME 正确')
      ok(sw.headers.get('cache-control') === 'no-cache', 'sw.js 不长缓存')

      const manifest = await fetch(`${base}/manifest.webmanifest`)
      ok(manifest.status === 200 && (manifest.headers.get('content-type') || '').includes('manifest+json'), 'manifest.webmanifest MIME 正确')

      const asset = await fetch(`${base}/assets/app.deadbeef.js`)
      ok(asset.status === 200 && (asset.headers.get('cache-control') || '').includes('immutable'), '带哈希资源启用 immutable 长缓存')

      const spa = await fetch(`${base}/session/abc`)
      ok(spa.status === 200 && (await spa.text()).includes('Inkstone'), '无扩展名路径 SPA 回退到 index.html')

      const missingAsset = await fetch(`${base}/assets/missing.js`)
      ok(missingAsset.status === 404, '不存在的静态文件返回 404')

      const font = await fetch(`${base}/assets/noto-BBBBBBBB.woff2`)
      ok(font.status === 200 && font.headers.get('content-type') === 'font/woff2' && (await font.text()) === 'desktop font', '网页版没带的字体从桌面端字体目录取')
      ok((await (await fetch(`${base}/assets/own-AAAAAAAA.woff2`)).text()) === 'web copy', '网页版自己有的文件优先')
      const shared = await Promise.all(['assets/index-CCCCCCCC.js', 'noto-BBBBBBBB.woff2', 'assets/%2e%2e/secret.woff2', 'assets/none-DDDDDDDD.woff2'].map((path) => fetch(`${base}/${path}`)))
      ok(shared.every((res) => res.status === 404), '桌面端目录只给字体文件，别的名字、别的路径和不存在的都是 404')

      const traversal1 = await fetch(`${base}/../secret.txt`)
      const traversal2 = await fetch(`${base}/%2e%2e/secret.txt`)
      ok(!(await traversal1.text()).includes('TOP_SECRET') && !(await traversal2.text()).includes('TOP_SECRET'), '拒绝路径穿越，不泄露目录外文件')

      const health = await fetch(`${base}/remote/v1/health`)
      ok(health.status === 200 && (await health.json()).ok === true, '/remote/v1/health 仍走 API')

      const badOrigin = await fetch(`${base}/remote/v1/health`, { headers: { origin: 'https://evil.example' } })
      ok(badOrigin.status === 403, '/remote/v1/* 仍严格拒绝跨域 Origin 头')
    } finally {
      await server.stop()
    }
  })

  // 手机 App（Capacitor）页面来源是 http://localhost / capacitor://localhost，和电脑端地址对不上；
  // 只放行这两个固定来源的 WebSocket 升级，其余跨域来源仍被断开，普通 HTTP 接口也不放宽
  const upgrades = []
  const tunnelServer = new RemoteServer({
    host: '127.0.0.1',
    port: 0,
    tunnel: {
      upgrade(req, socket) { upgrades.push(req.headers.origin ?? ''); socket.destroy() },
      async invite() { throw new Error('unused') }
    },
    handlers: {
      async snapshot() { return { sessions: [] } },
      async history() { return { ok: true, data: { messages: [] } } },
      async command() { return { ok: true } }
    }
  })
  await tunnelServer.start()
  const tryUpgrade = (origin, hostHeader) => new Promise((resolveUpgrade) => {
    const headers = { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' }
    if (origin) headers.origin = origin
    if (hostHeader) headers.host = hostHeader
    const req = request({ host: '127.0.0.1', port: tunnelServer.info.port, path: '/remote/v1/tunnel', headers })
    req.on('error', () => resolveUpgrade())
    req.on('response', () => resolveUpgrade())
    req.on('upgrade', (_res, socket) => { socket.destroy(); resolveUpgrade() })
    req.end()
  })
  try {
    const port = tunnelServer.info.port
    await tryUpgrade('http://localhost')
    await tryUpgrade('capacitor://localhost')
    ok(upgrades.length === 2 && upgrades[0] === 'http://localhost' && upgrades[1] === 'capacitor://localhost', '安卓 / iOS 套壳 App 的固定来源可以建立隧道连接')
    await tryUpgrade('http://localhost:8080')
    await tryUpgrade('https://localhost')
    await tryUpgrade('https://evil.example')
    await tryUpgrade('http://localhost.evil.example')
    ok(upgrades.length === 2, '带端口的 localhost、https 的 localhost、其他站点来源仍被拒绝')
    await tryUpgrade(`http://127.0.0.1:${port}`)
    await tryUpgrade('')
    ok(upgrades.length === 4, '同源网页和不带 Origin 的客户端照旧放行')
    const appHttp = await fetch(`http://127.0.0.1:${port}/remote/v1/health`, { headers: { origin: 'http://localhost' } })
    ok(appHttp.status === 403, '普通 HTTP 接口不因 App 来源放宽，网页端只走 WebSocket')
    const raw = (head) => new Promise((resolveRaw, reject) => {
      const socket = connect({ host: '127.0.0.1', port }, () => socket.write(head))
      let text = ''
      socket.on('data', (chunk) => { text += chunk })
      socket.on('close', () => resolveRaw(text))
      socket.on('error', reject)
      setTimeout(() => socket.destroy(), 2000).unref()
    })
    const badHttp = await raw('GET // HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n')
    ok(badHttp.startsWith('HTTP/1.1 400'), '畸形请求路径 HTTP 返回 400', badHttp.slice(0, 40))
    const badUpgrade = await raw('GET // HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n')
    ok(badUpgrade === '', '畸形请求路径的 Upgrade 直接断开且服务仍在', badUpgrade.slice(0, 40))
    ok((await fetch(`http://127.0.0.1:${port}/remote/v1/health`)).status !== 0, '畸形请求之后服务仍能响应')
  } finally {
    await tunnelServer.stop()
  }
})
