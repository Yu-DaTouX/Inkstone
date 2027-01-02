import './lib/test-isolate.mjs'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { SubagentController } = await compile('src/main/subagents.ts')
  const work = await mkdtemp(join(tmpdir(), 'inkstone-subagent-finished-'))
  const pushed = []
  const ctrl = new SubagentController({
    cwd: work, archiveDir: join(work, 'archive'), onChange: (run) => pushed.push(run), onFinished: () => {}, freeMemory: () => 64 * 2 ** 30,
    prepare: async (rootCwd, _id, isolation) => ({ rootCwd, cwd: rootCwd, isolation }),
    createRpc: () => {
      const rpc = new EventEmitter()
      rpc.running = false
      rpc.spawn = () => { rpc.running = true }
      rpc.close = async () => { rpc.running = false }
      rpc.command = async (type) => ({ success: true, data: type === 'get_state' ? {} : undefined })
      return rpc
    }
  })
  ctrl.waitTranscriptQuiet = async () => {}
  const finish = async (name, chars) => {
    const started = await ctrl.start(name, undefined, 'controlled-cwd')
    const run = ctrl.runs.get(started.run.id)
    run.rpc.emit('event', { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: `${name} ${'过'.repeat(chars)}` }], stopReason: 'stop' } })
    run.rpc.emit('event', { type: 'agent_settled' })
    await run.settling
    return started.run.id
  }
  const held = () => [...ctrl.runs.keys()]
  try {
    const small = []
    for (let i = 0; i < 12; i++) small.push(await finish(`小任务${i}`, 10))
    ok(small.every((id) => held().includes(id)), '过程都很短时全部留在内存')

    const big = []
    for (let i = 0; i < 10; i++) big.push(await finish(`大任务${i}`, 3 * 1024 * 1024))
    ok(held().length === 8 && big.slice(-8).every((id) => held().includes(id)), '过程很长时只留最近 8 个', held().length)
    ok(ctrl.list().length === 22, '放掉的仍在列表里')
    const gone = big[0]
    ok(pushed.findLast((run) => run.id === gone)?.transcriptOmitted === true, '放掉时告诉界面改成按需读取')
    ok(ctrl.get(gone).result?.fullText.startsWith('大任务0'), '放掉后结论还在')
    const full = await ctrl.getFull(gone)
    ok(full.transcript.at(-1).text === `大任务0 ${'过'.repeat(3 * 1024 * 1024)}`, '打开时能从磁盘读回完整过程')

    const open = big.at(-1)
    ctrl.watch([open])
    for (let i = 0; i < 9; i++) await finish(`后来${i}`, 3 * 1024 * 1024)
    ok(held().includes(open) && held().length === 9, '正开着看的不放', held().length)
    ctrl.watch([])

    const save = ctrl.history.save
    ctrl.history.save = async () => { throw new Error('磁盘满') }
    const warn = console.warn
    console.warn = () => {}
    const unsaved = await finish('没存上', 3 * 1024 * 1024)
    console.warn = warn
    ctrl.history.save = save
    for (let i = 0; i < 9; i++) await finish(`再来${i}`, 3 * 1024 * 1024)
    ok(held().includes(unsaved) && ctrl.get(unsaved).transcript.length > 0, '没能写进磁盘的留在内存，不丢过程')
  } finally {
    await ctrl.stopAll()
    await rm(work, { recursive: true, force: true })
  }
})
