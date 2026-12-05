import { runSuite } from './lib/test-suite.mjs'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { testModulePlugin } from './lib/test-module-stubs.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const workers = []
  class FakeWorker extends EventEmitter {
    requests = []
    killed = false
    postMessage(request) { this.requests.push(request) }
    kill() { this.killed = true }
  }
  globalThis.__fileSearchFork = () => {
    const worker = new FakeWorker()
    workers.push(worker)
    return worker
  }
  const { runFileSearchJob, disposeFileSearch } = await compile('src/main/file-search-host.ts', {
    plugins: [testModulePlugin('fake-utility-process', {
      namespace: "test",
      imports: [[/^electron$/, 'electron']],
      load: () => ({
          contents: 'export const utilityProcess = { fork: () => globalThis.__fileSearchFork() }'
        })
    })]
  })
  const run = (controller = new AbortController()) => runFileSearchJob({ kind: 'name' }, controller.signal)
  const flush = () => new Promise((resolve) => setImmediate(resolve))
  const stopped = assert.rejects(run(), /搜索进程已退出/)
  disposeFileSearch()
  const timed = new AbortController()
  const timedOut = assert.rejects(run(timed), /timeout/)
  const sibling = assert.rejects(run(), /搜索进程已退出/)
  await stopped
  await flush()
  const [first] = workers
  ok(workers.length === 1 && first.requests.length === 2, '取消中的启动被淘汰，后续两条搜索共享新进程')
  timed.abort('timeout')
  await Promise.all([timedOut, sibling])
  ok(first.killed, '搜索超时会关闭所属进程并拒绝同进程的待处理请求')

  const next = run()
  await flush()
  const second = workers[1]
  const { id } = second.requests[0]
  first.emit('message', { id, value: 'stale' })
  first.emit('exit')
  second.emit('message', { id, value: 'fresh' })
  ok(await next === 'fresh' && !second.killed, '旧进程迟到的消息和退出事件不影响替代进程')
  disposeFileSearch()
})
