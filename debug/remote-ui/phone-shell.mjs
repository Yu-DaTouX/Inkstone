import { createServer, request } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const dist = join(root, 'out/remote-ui')
const host = process.env.REMOTE_UI_HOST ?? 'http://127.0.0.1:47321'
const token = process.env.REMOTE_UI_TOKEN ?? ''
const port = Number(process.env.REMOTE_UI_PORT ?? 47400)
const delayMs = Number(process.env.REMOTE_UI_DELAY_MS ?? 0)
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.json': 'application/json', '.wasm': 'application/wasm' }
const stats = { invokes: 0, failures: 0, channels: {} }

async function forward(path, method, headers, body, res) {
  if (delayMs) await new Promise((r) => setTimeout(r, delayMs))
  const target = new URL(path, host)
  const req = request(target, { method, headers: { ...headers, authorization: `Bearer ${token}` } }, (upstream) => {
    res.writeHead(upstream.statusCode ?? 502, upstream.headers)
    upstream.pipe(res)
  })
  req.on('error', (error) => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: false, error: String(error) }))
  })
  req.end(body)
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://shell')
  if (url.pathname === '/bridge/invoke' && req.method === 'POST') {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    try {
      const channel = JSON.parse(body.toString('utf8')).channel
      stats.invokes++
      stats.channels[channel] = (stats.channels[channel] ?? 0) + 1
    } catch { }
    return forward('/remote/v1/ui/invoke', 'POST', { 'content-type': 'application/json', 'content-length': body.length }, body, res)
  }
  if (url.pathname === '/bridge/push') return forward('/remote/v1/ui/push', 'GET', {}, undefined, res)
  if (url.pathname === '/bridge/stats') {
    res.writeHead(200, { 'content-type': 'application/json' })
    return res.end(JSON.stringify(stats))
  }
  const file = normalize(join(dist, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname)))
  if (!file.startsWith(dist)) {
    res.writeHead(403)
    return res.end()
  }
  try {
    const data = await readFile(file)
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' })
    res.end(data)
  } catch {
    res.writeHead(404)
    res.end()
  }
}).listen(port, '127.0.0.1', () => console.log(`phone-shell http://127.0.0.1:${port} -> ${host}`))
