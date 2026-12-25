import { runSuite } from './lib/test-suite.mjs'
import { importTestFile, importTestOutput } from './lib/test-bundle.mjs'
import { withTestDir } from './lib/test-env.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { REMOTE_VERSION, VERSION_HEADERS, callPath } from './lib/remote-call.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  // remote-image
  {
    await withTestDir('inkstone-remote-image-', async (dir) => {
      const outfile = join(dir, 'remote-image.mjs')
      const { fetchRemoteImage, createPinnedFetch, REMOTE_IMAGE_MAX_BYTES } = await importTestOutput({ entryPoints: ['src/main/remote-image.ts'], outfile, logLevel: 'silent' })

      const png = Buffer.from('89504e470d0a1a0a', 'hex')
      const respond = (status, headers, body = Buffer.alloc(0)) => new Response(status >= 300 && status < 400 ? null : body, { status, headers })
      const gate = (decision, asked = []) => ({
        peek: () => decision,
        check: async (sessionId, url) => {
          asked.push([sessionId, url])
          return decision === 'ask' ? 'allow' : decision
        }
      })
      const publicHost = async () => false
      const deps = (decision, fetchImpl, extra = {}) => ({ gate: gate(decision, extra.asked), fetchImpl, isPrivate: extra.isPrivate ?? publicHost })
      let fetched = 0
      const okFetch = async () => {
        fetched++
        return respond(200, { 'content-type': 'image/png' }, png)
      }

      let r = await fetchRemoteImage(deps('ask', okFetch), 's1', 'https://img.example.com/a.png', false)
      assert.deepEqual(r, { ok: false, code: 'needs-consent' })
      assert.equal(fetched, 0, 'no network before consent')

      const asked = []
      r = await fetchRemoteImage(deps('ask', okFetch, { asked }), 's1', 'https://img.example.com/a.png', true)
      assert.equal(r.ok, true)
      assert.equal(r.dataUrl, `data:image/png;base64,${png.toString('base64')}`)
      assert.deepEqual(asked, [['s1', 'https://img.example.com/a.png']], 'prompt goes through the site gate')

      r = await fetchRemoteImage(deps('deny', okFetch), 's1', 'https://img.example.com/a.png', true)
      assert.equal(r.code, 'denied')

      r = await fetchRemoteImage(deps('allow', okFetch), 's1', 'file:///C:/secret.png', true)
      assert.equal(r.code, 'bad-url')

      r = await fetchRemoteImage(deps('allow', okFetch), 's1', 'http://127.0.0.1/a.png', true)
      assert.equal(r.code, 'private-host')
      r = await fetchRemoteImage(deps('allow', okFetch, { isPrivate: async () => true }), 's1', 'https://rebind.example.com/a.png', true)
      assert.equal(r.code, 'private-host', 'DNS answers pointing inside are refused')

      const redirectInside = async (url) => url.includes('outside') ? respond(302, { location: 'http://192.168.1.2/x.png' }) : okFetch()
      r = await fetchRemoteImage(deps('allow', redirectInside), 's1', 'https://outside.example.com/a.png', true)
      assert.equal(r.code, 'private-host', 'redirects are re-checked')

      r = await fetchRemoteImage(deps('allow', async () => respond(200, { 'content-type': 'text/html' }, Buffer.from('<html>'))), 's1', 'https://img.example.com/a.png', true)
      assert.equal(r.code, 'not-image')

      r = await fetchRemoteImage(deps('allow', async () => respond(200, { 'content-type': 'image/png', 'content-length': String(REMOTE_IMAGE_MAX_BYTES + 1) }, png)), 's1', 'https://img.example.com/a.png', true)
      assert.equal(r.code, 'too-large')

      r = await fetchRemoteImage(deps('allow', async () => respond(404, { 'content-type': 'image/png' })), 's1', 'https://img.example.com/a.png', true)
      assert.equal(r.code, 'http')

      r = await fetchRemoteImage({ gate: null, fetchImpl: okFetch, isPrivate: publicHost }, 's1', 'https://img.example.com/a.png', true)
      assert.equal(r.code, 'denied')

      const hits = []
      const local = createServer((req, res) => {
        hits.push(req.url)
        if (req.url === '/redirect') { res.writeHead(302, { location: '/a.png' }); res.end(); return }
        if (req.url === '/weird') { res.writeHead(600); res.end(); return }
        res.writeHead(200, { 'content-type': 'image/png' })
        res.end(png)
      })
      await new Promise((resolve) => local.listen(0, '127.0.0.1', resolve))
      const port = local.address().port
      try {
        const rebinding = createPinnedFetch(async () => [{ address: '127.0.0.1', family: 4 }])
        await assert.rejects(rebinding(`http://rebind.example.test:${port}/a.png`), /内网/, 'DNS 重绑定：名字解析到本机时连接前被拒绝')
        const mixed = createPinnedFetch(async () => [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }])
        await assert.rejects(mixed(`http://mixed.example.test:${port}/a.png`), /内网/, '多条解析里混入内网地址整体拒绝')
        await assert.rejects(createPinnedFetch()(`http://127.0.0.1:${port}/a.png`), /内网/, 'IP 字面量内网地址被拒绝')
        await assert.rejects(createPinnedFetch()(`http://[::ffff:7f00:1]:${port}/a.png`), /内网/, 'IPv4 映射的 IPv6 字面量被拒绝')
        assert.equal(hits.length, 0, '被拒绝的请求从未到达服务')
        const allowed = createPinnedFetch(async () => [{ address: '127.0.0.1', family: 4 }], () => false)
        const response = await allowed(`http://pinned.example.test:${port}/a.png`, { headers: { accept: 'image/*' } })
        assert.equal(response.status, 200)
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), png, '固定地址连接后能读到响应体')
        const redirected = await allowed(`http://pinned.example.test:${port}/redirect`, { redirect: 'manual' })
        await assert.rejects(allowed(`http://pinned.example.test:${port}/weird`), /unexpected status 600/, '超出 200-599 的状态码按网络错误处理而不是抛 RangeError')
        assert.equal(redirected.status, 302)
        assert.equal(redirected.headers.get('location'), '/a.png', '重定向原样交给上层逐跳复查')
        r = await fetchRemoteImage({ gate: gate('allow'), fetchImpl: createPinnedFetch(async () => [{ address: '127.0.0.1', family: 4 }]), isPrivate: publicHost }, 's1', `http://rebind.example.test:${port}/a.png`, true)
        assert.equal(r.ok, false, '名字通过预检但连接时解析成内网：整体失败')
        assert.equal(r.code, 'network')
      } finally {
        local.close()
      }

      console.log('remote-image: gate / private host / redirect / type / size checks passed')
    })
    ok(true, "remote-image")
  }
  // remote-message-window
  {
    await withTestDir('yan-remote-window-', async (dir) => {
        const w = await importTestFile(join(process.cwd(), 'src/web-remote/src/components/message-window.ts'), join(dir, 'window.mjs'))
        const ids = (n, prefix = 'm') => Array.from({ length: n }, (_, i) => `${prefix}${i}`)

        const small = ids(120)
        ok(JSON.stringify(w.windowRange(small, null)) === JSON.stringify({ start: 0, end: 120 }), '不足上限时跟随模式全部挂载')
        const big = ids(900)
        const tail = w.windowRange(big, null)
        ok(tail.start === 900 - w.WINDOW_MAX && tail.end === 900, `跟随模式只挂最后 ${w.WINDOW_MAX} 条`)

        const earlier = w.earlierRange(tail)
        ok(earlier.start === tail.start - w.WINDOW_STEP && earlier.end - earlier.start === w.WINDOW_MAX, '向前一步：起点前移，挂载条数不超过上限')
        const pinned = w.windowOf(big, earlier)
        ok(pinned && pinned.fromId === big[earlier.start] && pinned.toId === big[earlier.end - 1], '离开尾部后用两端 id 固定窗口')
        const appended = [...big, 'n0', 'n1']
        const kept = w.windowRange(appended, pinned)
        ok(kept.start === earlier.start && kept.end === earlier.end, '流式追加时固定窗口不动')
        const prepended = [...ids(150, 'old'), ...big]
        const shifted = w.windowRange(prepended, pinned)
        ok(shifted.start === earlier.start + 150 && shifted.end === earlier.end + 150, '前面插入更早一页后窗口按 id 跟着平移')

        const later = w.laterRange(earlier, big.length)
        ok(later.end === Math.min(900, earlier.end + w.WINDOW_STEP) && later.end - later.start <= w.WINDOW_MAX, '向后一步：终点后移，挂载条数不超过上限')
        ok(w.windowOf(big, w.laterRange(later, big.length)) === null, '回到尾部且不超上限时恢复跟随')

        const loaded = [...ids(150, 'old'), ...ids(300)]
        const fromServer = w.windowOf(loaded, w.earlierRange({ start: 150, end: loaded.length }, 150))
        const shown = w.windowRange(loaded, fromServer)
        ok(shown.start === 0 && shown.end === w.WINDOW_MAX, '服务端翻来的一页挂进窗口，尾部按上限让出')
        ok(fromServer.toId === loaded[w.WINDOW_MAX - 1], '尾部被让出时记录窗口末条')

        ok(JSON.stringify(w.windowRange(ids(10, 'x'), pinned)) === JSON.stringify({ start: 0, end: 10 }), '找不到窗口起点（整份历史换了）时回到跟随')
        const lost = w.windowRange([...big.slice(0, 500)], { fromId: big[100], toId: 'gone' })
        ok(lost.start === 100 && lost.end === 100 + w.WINDOW_MAX, '找不到窗口末条时按上限截断')
        let start = 0
        let range = { start: 0, end: w.WINDOW_MAX }
        for (let step = 0; step < 20; step += 1) {
          range = w.laterRange(range, big.length)
          start = range.start
          if (range.end - range.start > w.WINDOW_MAX) break
        }
        ok(range.end === 900 && range.end - range.start <= w.WINDOW_MAX && start >= 0, '连续向后翻页始终不超过上限')
      })
  }
  // remote-phone-only
  {
    const dir = await mkdtemp(join(tmpdir(), 'inkstone-phone-only-'))
    let server
    try {
      const bundle = async (entry, name) => {
        const outfile = join(dir, `${name}.mjs`)
        await build({ entryPoints: [entry], outfile, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
        return import(pathToFileURL(outfile).href)
      }
      const { RemoteServer } = await bundle('src/main/remote-server.ts', 'server')
      const { RemoteDeviceStore } = await bundle('src/main/remote-devices.ts', 'devices')

      const hash = (token) => createHash('sha256').update(token, 'utf8').digest('hex')
      const peerToken = 'p'.repeat(43)
      const agentToken = 'a'.repeat(43)
      const phoneToken = 'f'.repeat(43)
      const storeDir = join(dir, 'store')
      await mkdir(storeDir, { recursive: true })
      await writeFile(join(storeDir, 'remote-devices.json'), JSON.stringify({
        version: 1,
        devices: [
          { id: 'device-old-peer', name: '老电脑', kind: 'peer', createdAt: 1, lastSeenAt: null, revokedAt: null, tokenHash: hash(peerToken) },
          { id: 'device-old-agent', name: '礁石', kind: 'agent', createdAt: 1, lastSeenAt: null, revokedAt: null, tokenHash: hash(agentToken) },
          { id: 'device-phone', name: '手机', createdAt: 1, lastSeenAt: null, revokedAt: null, tokenHash: hash(phoneToken) }
        ]
      }), 'utf8')
      const store = new RemoteDeviceStore(storeDir)
      const listed = await store.list()
      assert.deepEqual(listed.map((item) => item.name), ['手机'], '旧的另一台砚与礁石记录读入时丢弃，没写类型的按手机保留')

      const commands = []
      server = new RemoteServer({
        host: '127.0.0.1',
        port: 0,
        devices: store,
        handlers: {
          async snapshot() { return { sessions: [{ id: 's-a' }] } },
          async history(sessionId) { commands.push(['history', sessionId]); return { ok: true, data: {} } },
          async command(command) { commands.push(command); return { ok: true, data: command } }
        }
      })
      const info = await server.start()
      const call = async (method, path, token, body) => {
        const response = await fetch(`http://127.0.0.1:${info.port}${path}`, {
          method,
          headers: {
            ...VERSION_HEADERS,
            ...(token ? { authorization: `Bearer ${token}` } : {}),
            ...(body !== undefined ? { 'content-type': 'application/json' } : {})
          },
          body: body === undefined ? undefined : JSON.stringify(body)
        })
        return { status: response.status, body: await response.json().catch(() => ({})) }
      }

      for (const token of [peerToken, agentToken]) {
        for (const action of ['info', 'status', 'sessions']) {
          assert.equal((await call('POST', callPath(action), token, {})).status, 401, `旧令牌 ${action}`)
        }
      }
      assert.equal(commands.length, 0, '旧令牌没有到达任何处理器')
      assert.equal((await call('POST', callPath('sessions'), phoneToken, {})).status, 200, '手机令牌照常可用')

      for (const kind of [undefined, 'peer', 'agent']) {
        const pairing = store.startPairing()
        const paired = await call('POST', '/remote/v1/pair', null, { code: pairing.code, deviceName: `新手机-${kind}`, ...(kind ? { kind } : {}) })
        assert.equal(paired.status, 200, `声明 ${kind} 也按手机配对`)
        assert.equal(paired.body.device.kind, 'phone')
      }

      console.log('test-remote-phone-only: PASS')
    } finally {
      await server?.stop().catch(() => undefined)
      await rm(dir, { recursive: true, force: true })
    }
    ok(true, "remote-phone-only")
  }
})
