import './lib/test-isolate.mjs'
import { mock } from 'node:test'
import { EventEmitter } from 'node:events'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { RelayLink } = await compile('src/main/relay-bridge/link.ts')
  const sockets = [], pipes = []
  class Socket extends EventEmitter {
    readyState = 0
    constructor() { super(); sockets.push(this) }
    addEventListener(...args) { this.on(...args) }
    open() { this.readyState = 1; this.emit('open') }
    frame(t) { this.emit('message', { data: JSON.stringify({ t, c: 1 }) }) }
    close() { this.readyState = 3; this.emit('close', { code: 1006 }) }
    send() {}
  }
  const link = new RelayLink({ url: 'http://127.0.0.1', secret: 'test', WebSocket: Socket, onPipe: p => pipes.push(p) })
  const clock = mock.timers
  clock.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 100000 })
  try {
    link.start()
    const first = sockets[0]
    first.open(); first.frame('open'); first.close()
    clock.tick(2000)
    const second = sockets[1]
    second.open(); second.frame('open')
    first.frame('close')
    ok(!pipes[0].open && pipes[1].open, '重启后复用编号，旧连接迟到的 close 不踢掉新管道')
  } finally { link.stop(); clock.reset() }
})
