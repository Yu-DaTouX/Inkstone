import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { mock } from 'node:test'
import { WebSocketServer } from 'ws'
import { runSuite } from './lib/test-suite.mjs'

// 回环代理只控制密文帧的交付，不替代客户端、桥、回执存储或远程 HTTP 服务。
await runSuite(import.meta.url, async (ok, _, { compileInline, tempDir }) => {
  const M = await compileInline(`
    export { RemoteServer } from './src/main/remote-server'
    export { RemoteDeviceStore } from './src/main/remote-devices'
    export { RelayBridge } from './src/main/relay-bridge'
    export * from './src/web-remote/src/api/tunnel'
    export { pairViaPayload, RemoteClient } from './src/web-remote/src/api/client'
  `, { alias: { '@shared': `${process.cwd()}/src/shared` } })
  const dir = await tempDir(), devices = new M.RemoteDeviceStore(dir)
  const relayToken = 'loopback-synthetic-token-0123456789'
  const sent = [], cursors = []
  const file = Buffer.from('文件🎨'.repeat(140000))
  const path = join(dir, 'fixture.txt')
  await writeFile(path, file)
  let questions = []
  const handlers = {
    async snapshot() { return { sessions: [{ id: 's' }], questions } },
    async questions() { return questions },
    async history(id, limit, before) {
      cursors.push(before)
      return { ok: true, data: { messages: [{ id: before ? 'earlier' : 'tail' }] } }
    },
    async command(cmd) { sent.push(cmd); return { ok: true, data: { accepted: true } } },
    async image() { return { path, bytes: file.length, mediaType: 'image/png' } },
    async artifact() { return { path, bytes: file.length, mediaType: 'text/plain', filename: 'fixture.txt' } }
  }
  const server = new M.RemoteServer({ host: '127.0.0.1', port: 0, devices, handlers, relayToken })
  const bridge = new M.RelayBridge(dir, {
    target: () => ({ host: '127.0.0.1', port: server.info.port, relayToken }), startYanPairing: () => devices.startPairing()
  })
  const proxy = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(proxy, 'listening')
  const url = `ws://127.0.0.1:${proxy.address().port}`
  let cutDown = 0, hold, stalled, upstream
  const dials = []
  proxy.on('connection', (ws, req) => {
    dials.push(req.url)
    ws.on('error', () => {})
    if (req.url === '/stall') { stalled.resolve(ws); return }
    const pipe = {
      close: () => ws.close(),
      send(text) {
        if (ws.readyState !== 1) return
        if (cutDown && !--cutDown) return ws.terminate()
        if (hold) { hold.resolve(() => ws.send(text)); return }
        ws.send(text)
      }
    }
    bridge.acceptPipe(pipe)
    upstream = req.socket
    ws.on('message', data => pipe.onmessage(data.toString()))
    ws.on('close', () => pipe.onclose())
  })
  const clock = mock.timers
  try {
    await server.start(); await bridge.prepare()
    const { link } = await bridge.pairLink('phone', [url + '/direct'])
    const conn = await M.pairViaPayload(M.parsePairingPayload(link), 'test')
    const client = new M.RemoteClient(conn), tunnel = M.RelayTunnel.for(conn.relay)
    const lost = { status: 0 }
    let received = 0
    upstream.prependOnceListener('data', bytes => { received = bytes.length; upstream.destroy() })
    const images = [{ mimeType: 'image/jpeg', data: Buffer.concat([Buffer.from([255, 216, 255]), Buffer.alloc(1024 * 1024)]).toString('base64') }]
    await assert.rejects(client.send('s', '带图', images), lost)
    ok(received > 0 && received < images[0].data.length && !sent.length && (await client.recoverSend('s')).attachments, '大图上行中断，保留带附件的待确认消息，不静默发送纯文本')
    await client.send('s', '带图', images)
    ok(sent.length === 1 && sent[0].images[0].data === images[0].data, '手动重试后图片完整且只执行一次')
    cutDown = 1
    await assert.rejects(client.send('s', '回执丢失'), lost)
    await client.send('s', '回执丢失')
    ok(sent.length === 2 && !client.outbox.latest('s'), '已执行后断开，重试只核对电脑回执')
    for (const read of [() => client.fetchImageDataUrl('s', 'm', 0), () => client.fetchArtifact('s', 'a')]) {
      cutDown = 3
      await assert.rejects(read())
      assert.equal(tunnel.pending.size, 0)
      const result = await read()
      if (typeof result === 'string') assert.equal(result === `data:image/png;base64,${file.toString('base64')}`, true)
      else assert.equal(result.text === file.toString(), true)
    }
    ok(true, '大图和文件收到首块后断开，不交付残片，重读逐字节一致')
    cutDown = 1
    await assert.rejects(client.history('s', 150, 'tail'), lost)
    assert.equal((await client.history('s', 150, 'tail')).messages[0].id, 'earlier')
    assert.deepEqual(cursors, ['tail', 'tail'])
    ok(true, '翻页断开后原游标可用')
    questions = [{ id: 'expired' }, { id: 'answered' }]
    hold = Promise.withResolvers()
    const late = client.questions(), release = await hold.promise
    hold = null
    questions = [{ id: 'new', sensitive: true, method: 'confirm' }, { id: 'ask', method: 'input' }]
    release()
    assert.deepEqual((await late).questions.map(q => q.id), ['expired', 'answered'])
    tunnel.reset()
    assert.deepEqual((await client.snapshot()).questions, questions)
    ok(true, '断线期间审批过期、问题被别处回答，新审批和提问随重连快照返回')
    hold = Promise.withResolvers()
    const frozen = client.snapshot()
    await hold.promise
    hold = null
    await assert.rejects(Promise.all([frozen, client.snapshot()]), lost)
    ok(!tunnel.connected && !tunnel.pending.size, '丢弃一帧后不误认后续乱序密文，全部挂起请求失败')
    cutDown = 1
    await assert.rejects(tunnel.connect())
    await tunnel.connect()
    ok(tunnel.connected, '握手中途断开后可重新建立隧道')
    tunnel.close()

    clock.enable({ apis: ['setTimeout'] })
    stalled = Promise.withResolvers()
    const config = { ...conn.relay, direct: [url + '/stall'], join: url + '/relay' }
    const race = M.RelayTunnel.for(config)
    const connected = race.connect()
    const socket = await stalled.promise
    const closed = once(socket, 'close')
    clock.tick(249)
    assert.equal(dials.at(-1), '/stall')
    clock.tick(1)
    await connected; await closed
    ok(race.via === 'relay' && !race.abortHandshake && !race.pending.size, '直连悬挂，中继 250ms 后胜出，落选连接实际关闭')
    race.close()
    const count = dials.length
    const fast = M.RelayTunnel.for({ ...config, direct: conn.relay.direct })
    await fast.connect(); clock.tick(15000)
    ok(fast.via === 'direct' && dials.length === count + 1, '直连胜出后取消中继拨号与握手超时')
    hold = Promise.withResolvers()
    fast.checkNetwork(); fast.checkNetwork('wake')
    await hold.promise
    clock.tick(3000)
    ok(!fast.connected && !fast.probeTimer, '换网与回前台共用探活，半开三秒即释放')
  } finally {
    clock.reset(); M.RelayTunnel.closeAll()
    for (const ws of proxy.clients) ws.terminate()
    await new Promise(done => proxy.close(done))
    bridge.stop(); await server.stop()
    // 认证成功不等最后在线时间落盘；先排空后台写入，再让测试框架回收临时目录。
    await Promise.all([bridge.store.queue, devices.queue])
    await Promise.all([bridge.store.writing, devices.writing])
  }
})
