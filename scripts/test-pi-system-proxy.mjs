import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { bundledPiRuntimeForTest } from './lib/pi-runtime-location.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { keepHostDirect, piProxyRoute, servePiProxy } = await compile('src/main/net/pi-system-proxy.ts', { platform: 'node' })
  const route = (rule) => piProxyRoute('https://provider.invalid', async () => rule)
  for (const host of ['localhost', 'test.localhost', '127.0.0.1', '[::1]', '192.168.1.2', 'server.local']) {
    assert.equal(await piProxyRoute('http://' + host, async () => assert.fail('local lookup')), null)
  }
  assert.equal(await route('DIRECT; PROXY other:1234'), null)
  assert.equal(await route('HTTPS [::1]:8888; DIRECT'), 'https://[::1]:8888/')
  assert.equal(await route('SOCKS5 localhost:1080'), 'socks5://localhost:1080')
  await assert.rejects(route('SOCKS4 localhost:1234; DIRECT'))
  await assert.rejects(route('PROXY user:pass@localhost:1234'))
  await assert.rejects(piProxyRoute('https://provider.invalid/private', async () => 'DIRECT'))
  ok(true, '本地目标不查询代理，按系统首选路由，不接受路径或凭据')
  const direct = (env) => { keepHostDirect(env); return env }
  assert.deepEqual(direct({}), { NO_PROXY: '127.0.0.1,localhost' })
  assert.deepEqual(direct({ NO_PROXY: '' }), { NO_PROXY: '127.0.0.1,localhost' })
  assert.deepEqual(direct({ NO_PROXY: '*' }), { NO_PROXY: '*' })
  assert.deepEqual(direct({ NO_PROXY: 'corp.invalid, LOCALHOST' }), { NO_PROXY: 'corp.invalid, LOCALHOST,127.0.0.1' })
  assert.deepEqual(direct({ no_proxy: '127.0.0.1:80', NO_PROXY: 'a' }), { no_proxy: '127.0.0.1:80,127.0.0.1,localhost', NO_PROXY: 'a,127.0.0.1,localhost' })
  ok(true, '连回砚的地址加进 NO_PROXY，保留用户原有条目与 "*"')

  const runtime = bundledPiRuntimeForTest('pi 系统代理')
  if (!runtime) return
  const servers = []
  const observed = []
  async function listen(label) {
    const server = createServer((req, res) => { observed.push(label); res.end('ok') })
    server.on('connect', (req, socket) => {
      observed.push(`${label} ${req.url}`)
      socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n')
    })
    servers.push(server)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    return `127.0.0.1:${server.address().port}`
  }
  try {
    const first = await listen('one'), second = await listen('two'), local = await listen('direct')
    for (const mode of ['system', 'manual', 'setting', 'bypass']) await withTestDir('pi-system-proxy-', async dir => {
      const fixture = join(dir, 'fixture.mjs')
      await writeFile(fixture, `export default function(pi) {
        pi.on('session_start', async () => {
          await fetch('https://provider.invalid/private?query=secret', { signal: AbortSignal.timeout(3000) }).catch(() => {})
          await new Promise(done => {
            const ws = new WebSocket('wss://provider.invalid/ws')
            ws.onerror = done
            ws.onclose = done
            setTimeout(done, 3000).unref()
          })
          await fetch('http://${local}/status', { signal: AbortSignal.timeout(3000) })
          process.exit(0)
        })
      }`)
      const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(SystemRoot|ComSpec|Path|PATHEXT|TEMP|TMP|windir|SystemDrive)$/i.test(key)))
      Object.assign(env, { ELECTRON_RUN_AS_NODE: '1', HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, PI_OFFLINE: '1', PI_CODING_AGENT_DIR: dir, NO_PROXY: mode === 'bypass' ? '*' : '127.0.0.1' })
      if (mode === 'manual') env.HTTPS_PROXY = `http://${second}`
      if (mode === 'setting') await writeFile(join(dir, 'settings.json'), JSON.stringify({ httpProxy: `http://${second}` }))
      const child = spawn(process.execPath, [join(runtime, 'dist/bundle/cli.js'), '--mode', 'rpc', '--offline', '--no-extensions', '--extension', resolve('resources/pi-extensions/system-proxy.js'), '--extension', fixture], {
        cwd: dir, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe', 'ipc'], timeout: 20000
      })
      const origins = []
      servePiProxy(child, async origin => { origins.push(origin); return `PROXY ${origins.length === 1 ? first : second}` })
      child.stdout.resume()
      let error = ''
      child.stderr.on('data', data => { error += data })
      const [code] = await once(child, 'close')
      assert.equal(code, 0, error)
      assert.deepEqual(observed.splice(0), mode === 'bypass' ? ['direct'] : [`${mode === 'system' ? 'one' : 'two'} provider.invalid:443`, 'two provider.invalid:443', 'direct'])
      if (mode === 'system') assert.deepEqual(origins, ['https://provider.invalid', 'https://provider.invalid'])
      if (mode === 'manual' || mode === 'setting') assert.equal(origins.length, 0)
      ok(true, `随包 pi HTTPS 与 WebSocket：${mode}`)
    })
  } finally {
    for (const server of servers) { server.closeAllConnections(); server.close() }
  }
})
