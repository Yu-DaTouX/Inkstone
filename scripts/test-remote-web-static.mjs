import './lib/test-isolate.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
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

    const server = new RemoteServer({
      host: '127.0.0.1',
      port: 0,
      staticDir,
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
})
