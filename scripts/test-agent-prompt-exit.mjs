import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, _, { tempDir, compileInline }) => {
  const root = await tempDir()
  const { PiRpc, AgentController } = await compileInline(`
    export { PiRpc } from './src/main/protocol'
    export { AgentController } from './src/main/agent'
  `, { electron: true, external: ['@modelcontextprotocol/*'] })
  const cli = join(root, 'exit-before-ack.mjs')
  await writeFile(cli, `
    import { appendFileSync } from 'node:fs'
    import { createInterface } from 'node:readline'
    const input = createInterface({ input: process.stdin })
    input.on('line', line => {
      const { id, type, message } = JSON.parse(line)
      if (type !== 'prompt') return
      appendFileSync('received', JSON.stringify({ id, message }) + '\\n')
      if (id !== 'request-1') process.exit(17)
    })
  `)
  const rpc = new PiRpc({ cwd: root, piBin: cli })
  const ctl = new AgentController({ cwd: root, push: () => {} })
  ctl.state = { sessionId: 'exit', cwd: root }
  ctl.rpc = rpc
  rpc.spawn()
  try {
    const send = () => rpc.command('prompt', { message: '重复文本' }, { id: 'request-1' })
    const first = assert.rejects(send(), /code=17/)
    const duplicate = assert.rejects(send(), /request-1/)
    const pending = ctl.send('重复文本').catch(error => ({ ok: false, error: error.message }))
    const [,, result] = await Promise.all([first, duplicate, pending])
    const received = (await readFile(join(root, 'received'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    ok(received.length === 2 && new Set(received.map(row => row.id)).size === 2 && received.every(row => row.message === '重复文本'),
      '同一在途请求 ID 不重复下发，另一个同文发送仍能独立到达')
    ok(!result.ok && /code=17/.test(result.error) && !rpc.running && !ctl.hasSessionOperationInFlight() && !ctl.queueSnapshot().followUp.length,
      '确认前子进程退出：在途发送及时报退出而非超时，不残留忙态和幽灵队列')
  } finally {
    await ctl.stop()
  }
})
