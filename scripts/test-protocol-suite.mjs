import { runSuite } from './lib/test-suite.mjs'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'

await runSuite(import.meta.url, async (ok, compile, { tempDir, withEnv }) => {
  const { resolvePi, piInfo, resetPiVersionCache, PiRpc } = await compile('src/main/protocol.ts', { external: ['electron'] })

  // 1. pi-locate
  {
    const piTmp = await tempDir('yan-pi-')
    const fakeCli = join(piTmp, 'fake-cli.cjs'), nextCli = join(piTmp, 'next-cli.cjs'), flag = join(piTmp, 'release')
    await writeFile(fakeCli, 'console.log("1.2.3")\n')
    await writeFile(nextCli, 'console.log("4.5.6")\n')
    await withEnv({ YAN_PI_BIN: fakeCli }, async () => {
      const envProbe = resolvePi(), ovProbe = resolvePi({ override: fakeCli })
      ok(envProbe.source === 'env' && envProbe.args.includes(fakeCli) && ovProbe.source === 'override' && (ovProbe.home === undefined || typeof ovProbe.home === 'string'), 'resolvePi 来源与优先级正确')
      resetPiVersionCache()
      const info = await piInfo(fakeCli, { fresh: true })
      const changed = await piInfo(nextCli)
      ok(info.source === 'override' && info.bin === fakeCli && typeof info.bundledAvailable === 'boolean' && info.version === '1.2.3' && changed.bin === nextCli && changed.version === '4.5.6', 'piInfo 版本探测与切换正确')
      await writeFile(fakeCli, `const fs = require('node:fs'); const t = setInterval(() => { if (!fs.existsSync(${JSON.stringify(flag)})) return; clearInterval(t); console.log('1.2.3'); }, 10);\n`)
      const stale = piInfo(fakeCli, { fresh: true })
      try {
        resetPiVersionCache()
        ok((await piInfo(nextCli, { fresh: true })).version === '4.5.6', '旧探测未完成时重探可先返新版本')
      } finally {
        await writeFile(flag, '')
        await stale
      }
      ok((await stale).version === '1.2.3' && (await piInfo(nextCli)).version === '4.5.6', '旧探测回执不污染新版本缓存')
    })
  }

  // 2. pi-respond-write
  {
    const fakeRpc = (write) => {
      const rpc = new PiRpc({ cwd: process.cwd() })
      rpc.child = { stdin: { destroyed: false, writable: true, write } }
      return rpc
    }
    const lines = []
    const rpc = fakeRpc((line, _enc, cb) => { lines.push(line); setImmediate(() => cb(null)); return true })
    ok((await rpc.respondUi({ id: 'q1', value: 'A' })) === true && lines.length === 1 && lines[0].includes('extension_ui_response'), 'respondUi 写入回调成功才返回 true')
    const circular = {}; circular.self = circular
    ok((await rpc.respondUi({ id: 'q2', value: circular })) === false && lines.length === 1 && (await rpc.respondUi({ id: 'q3', type: 'other', value: 'B' })), '不可序列化不写入且不影响后续回执')
    assert.deepEqual(JSON.parse(lines[1]), { id: 'q3', type: 'extension_ui_response', value: 'B' })
    const failing = fakeRpc((_l, _e, cb) => { setImmediate(() => cb(new Error('EPIPE'))); return true })
    const throwing = fakeRpc(() => { throw new Error('stdin closed') })
    const closed = fakeRpc((_l, _e, cb) => cb(null)); closed.child.stdin.destroyed = true
    const stopped = fakeRpc((_l, _e, cb) => cb(null)); stopped.closed = true
    ok(!(await failing.respondUi({ id: 'q1' })) && !(await throwing.respondUi({ id: 'q1' })) && !(await closed.respondUi({ id: 'q1' })) && !(await stopped.respondUi({ id: 'q1' })), 'EPIPE/同步抛错/stdin 销毁/RPC 关闭均返回 false')
  }

  // 3. rpc-framing
  {
    const rpc = new PiRpc({ cwd: process.cwd(), piBin: process.execPath })
    const child = new EventEmitter(), writes = [], frames = [], diagnostics = []
    child.stdin = { write(line, _enc, done) { writes.push({ frame: JSON.parse(line), done }) } }
    rpc.child = child
    rpc.on('stderr', (l) => diagnostics.push(l))
    rpc.on('event', (f) => frames.push(f))
    rpc.feed('null\n42\ntrue\n[1,2]\n{"type":"revision","revision":1}\r\n')
    ok(diagnostics.length === 4 && frames.length === 1 && frames[0].type === 'revision', '丢弃非对象 JSON 并保留合法帧')

    const burst = new PiRpc({ cwd: process.cwd(), piBin: process.execPath })
    const stdout = new PassThrough(); stdout.setEncoding('utf8')
    const received = []
    burst.on('event', (f) => received.push(f.index))
    stdout.on('data', (c) => burst.feed(c, stdout))
    const ended = once(stdout, 'end')
    const records = Array.from({ length: 2048 }, (_, i) => JSON.stringify({ type: '事件', index: i }) + '\r\n')
    stdout.write(records.join('') + '{"type":"尾')
    const firstTurn = received.length
    stdout.end('帧","index":2048}\n')
    await ended
    burst.feed('x'.repeat(1024 * 1024)); burst.finishExit(0, null)
    ok(firstTurn > 0 && firstTurn < records.length && received.length === 2049 && burst.parts.length === 0 && burst.partsLen === 0, '大批量背压让出事件循环、尾帧有序且退出立即释放缓冲')

    const large = 'x'.repeat(64 * 1024 * 1024)
    rpc.feed(large); rpc.feed('x'); rpc.feed('{"type":"discard-overlong-tail"}\n{"type":"after-split"}\n')
    const beforeDiag = diagnostics.length
    rpc.feed(`${large}x\n{"type":"after-single"}\n`)
    ok(frames.map((f) => f.type).join() === 'revision,after-split,after-single' && diagnostics.length === beforeDiag + 1 && !diagnostics.at(-1).includes('xxxxx'), '超长行跨块/同块安全跳过且不泄露诊断内容')

    const first = rpc.command('get_state', { id: 'not-the-id', type: 'not-the-command', value: 3 }, { id: 'same' })
    assert.deepEqual(writes[0].frame, { id: 'same', type: 'get_state', value: 3 })
    await assert.rejects(rpc.command('other', {}, { id: 'same' }), /same/)
    rpc.feed('{"type":"response","id":"same","success":true}\n')
    ok(writes.length === 1 && (await first).success === true, '请求 ID/命令名不可覆盖且重复 ID 拒绝')

    const next = rpc.command('get_state', {}, { id: 'same' })
    writes[0].done(new Error('late stdin write callback'))
    rpc.feed('{"type":"response","id":"same","success":true}\n')
    ok((await next).success === true, '迟到写入失败不清理新请求')

    const circular = {}; circular.circular = circular
    await assert.rejects(rpc.command('get_state', circular, { id: 'serialize' }))
    child.stdin.write = () => { throw new Error('stdin closed') }
    await assert.rejects(rpc.command('get_state', {}, { id: 'closed' }), /stdin closed/)
    ok(!rpc.pending.has('serialize') && !rpc.pending.has('closed'), '序列化/同步写入失败不留 pending')

    child.stdin.write = () => {}
    const inFlight = rpc.command('get_state', {}, { id: 'closing' }).then(() => 'resolved', () => 'rejected')
    const closing = rpc.close()
    try {
      rpc.feed('{"type":"response","id":"closing","success":true}\n')
      ok((await inFlight) === 'rejected' && !rpc.pending.size, '主动关闭立即拒绝在途请求')
    } finally {
      child.emit('exit', 0, null)
      await closing
    }
  }
})
