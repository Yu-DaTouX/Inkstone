import { runSuite } from './lib/test-suite.mjs'
import { EventEmitter, once } from 'node:events'
import { PassThrough } from 'node:stream'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, compile) => {
  const { PiRpc } = await compile('src/main/protocol.ts', { external: ['electron'] })
  const rpc = new PiRpc({ cwd: process.cwd(), piBin: process.execPath })
  const child = new EventEmitter()
  const writes = []
  const frames = []
  const diagnostics = []
  child.stdin = {
    write(line, _encoding, done) {
      writes.push({ frame: JSON.parse(line), done })
    }
  }
  rpc.child = child
  rpc.on('stderr', (line) => diagnostics.push(line))
  rpc.on('event', (frame) => frames.push(frame))
  rpc.feed('null\n42\ntrue\n[1,2]\n{"type":"revision","revision":1}\r\n')
  ok(diagnostics.length === 4 && frames.length === 1 && frames[0].type === 'revision', '只丢弃非对象 JSON；同段后续合法帧仍被处理')
  const burst = new PiRpc({ cwd: process.cwd(), piBin: process.execPath })
  const stdout = new PassThrough()
  stdout.setEncoding('utf8')
  const received = []
  burst.on('event', frame => received.push(frame.index))
  stdout.on('data', chunk => burst.feed(chunk, stdout))
  const ended = once(stdout, 'end')
  const records = Array.from({ length: 2048 }, (_, index) => JSON.stringify({ type: '事件', index }) + '\r\n')
  stdout.write(records.join('') + '{"type":"尾')
  const firstTurn = received.length
  stdout.end('帧","index":2048}\n')
  await ended
  ok(firstTurn > 0 && firstTurn < records.length, '大批量 RPC 帧主动让出事件循环')
  assert.deepEqual(received, Array.from({ length: 2049 }, (_, i) => i), '背压期间跨块尾帧与所有事件严格有序且不重复')
  burst.feed('x'.repeat(1024 * 1024))
  burst.finishExit(0, null)
  ok(burst.parts.length === 0 && burst.partsLen === 0, '进程退出立即释放未完成的 RPC 大帧')

  const large = 'x'.repeat(64 * 1024 * 1024)
  rpc.feed(large)
  rpc.feed('x')
  rpc.feed('{"type":"discard-overlong-tail"}\n{"type":"after-split"}\n')
  ok(frames.map((frame) => frame.type).join() === 'revision,after-split', '跨块超长行的尾巴不会被误当成独立 RPC 帧')
  const beforeOverlong = diagnostics.length
  rpc.feed(`${large}x\n{"type":"after-single"}\n`)
  ok(frames.at(-1).type === 'after-single' && diagnostics.length === beforeOverlong + 1 && !diagnostics.at(-1).includes('xxxxx'), '同块超长行跳过，不把内容写进诊断，也不影响后续帧')

  const first = rpc.command('get_state', { id: 'not-the-id', type: 'not-the-command', value: 3 }, { id: 'same' })
  assert.deepEqual(writes[0].frame, { id: 'same', type: 'get_state', value: 3 })
  ok(true, '宿主管理的请求 ID 和命令名不能被 payload 覆盖')
  await assert.rejects(rpc.command('other', {}, { id: 'same' }), /same/)
  ok(writes.length === 1, '重复请求 ID 不会再发送或覆盖首个请求')
  rpc.feed('{"type":"response","id":"same","success":true}\n')
  ok((await first).success === true, '首个请求仍收到自己的回执')

  const next = rpc.command('get_state', {}, { id: 'same' })
  writes[0].done(new Error('late stdin write callback'))
  rpc.feed('{"type":"response","id":"same","success":true}\n')
  ok((await next).success === true, '上一条请求的迟到写入失败不会清理新请求')

  const circular = {}
  circular.circular = circular
  await assert.rejects(rpc.command('get_state', circular, { id: 'serialize' }))
  ok(!rpc.pending.has('serialize'), '序列化失败不留下 pending 项或计时器')

  child.stdin.write = () => { throw new Error('stdin closed') }
  await assert.rejects(rpc.command('get_state', {}, { id: 'closed' }), /stdin closed/)
  ok(!rpc.pending.has('closed'), 'stdin 同步写入失败也不会留下 pending')

  child.stdin.write = () => {}
  const inFlight = rpc.command('get_state', {}, { id: 'closing' }).then(() => 'resolved', () => 'rejected')
  const closing = rpc.close()
  try {
    rpc.feed('{"type":"response","id":"closing","success":true}\n')
    ok((await inFlight) === 'rejected' && !rpc.pending.size, '主动关闭立即拒绝在途请求，迟到回执不能报成功')
  } finally {
    child.emit('exit', 0, null)
    await closing
  }
})
