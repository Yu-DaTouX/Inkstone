import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const fixture = `
    import childProcess from 'node:child_process'
    import { syncBuiltinESMExports } from 'node:module'
    import { EventEmitter } from 'node:events'
    childProcess.spawn = (file, args) => {
      const child = new EventEmitter()
      child.unref = () => {}
      const input = JSON.parse(Buffer.from(args[1].slice('--yan-control='.length), 'base64url'))
      console.log(JSON.stringify(input))
      process.nextTick(() => child.emit('error', new Error('fixture-launch-failed')))
      return child
    }
    syncBuiltinESMExports()
    process.argv.splice(1, 0, 'yan-control.mjs')
    try { await import('./scripts/yan-control.mjs') }
    catch (error) { console.log(error.message) }
  `
  const run = (...args) => spawnSync(process.execPath, ['--input-type=module', '-e', fixture, ...args], { encoding: 'utf8', timeout: 3000 })
  const input = (...args) => JSON.parse(run(...args).stdout.split('\n')[0])
  assert.equal(input('type', 'text=a=b==').text, 'a=b==')
  const click = input('click', 'x=1', 'y=2.5')
  assert.deepEqual([click.x, click.y], [1, 2.5])
  for (const x of ['', ' ', 'NaN', 'Infinity']) ok(run('click', 'x=' + x, 'y=1').stdout.includes('有限'), '无效坐标不执行点击')
  const failure = run('status')
  assert.equal(failure.status, 0, failure.stderr)
  ok(failure.stdout.includes('fixture-launch-failed'), '启动异步错误返回调用者，不导致控制桥进程崩溃')
})
