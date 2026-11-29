import './lib/test-isolate.mjs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

const MIB = 1024 * 1024

await runSuite(import.meta.url, async (ok, compile) => {
  const mem = await compile('src/main/subagent-memory.ts')
  const each = mem.SUBAGENT_MEMORY_ESTIMATE_BYTES
  const reserve = mem.SUBAGENT_MEMORY_RESERVE_BYTES

  ok(mem.subagentMemoryShortfall({ freeBytes: reserve + each, pending: 0 }) === null, '刚好够一个时放行')
  const short = mem.subagentMemoryShortfall({ freeBytes: reserve + each - 1, pending: 0 })
  ok(short && short.needMiB === (reserve + each) / MIB, '差一点时拒绝并给出所需内存')
  ok(mem.subagentMemoryShortfall({ freeBytes: reserve + 2 * each, pending: 1 }) === null, '正在启动的按已占用预留')
  ok(mem.subagentMemoryShortfall({ freeBytes: reserve + 2 * each - 1, pending: 1 }) !== null, '预留后不够就拒绝')
  ok(mem.subagentMemoryShortfall({ freeBytes: Number.NaN, pending: 0 }) !== null, '读不到可用内存按不足处理')
  ok(mem.checkSubagentMemory(0, true, () => 0) === null, '用户确认后不再检查')
  const message = mem.checkSubagentMemory(0, false, () => 0)
  ok(typeof message === 'string' && message.includes('--confirm-memory') && /用户|user/.test(message), '错误提示让模型先问用户并给出确认参数')
  ok(mem.memoryConfirmedParam({ memoryConfirmed: true }) && mem.memoryConfirmedParam({ 'confirm-memory': true }) && mem.memoryConfirmedParam({ 'confirm-memory': 'true' }), '请求文件与命令行参数都能确认')
  ok(!mem.memoryConfirmedParam({}) && !mem.memoryConfirmedParam({ memoryConfirmed: 'yes' }), '缺省或非法值不算确认')
  const room = mem.subagentMemoryRoom(1, () => reserve + 4 * each + 10)
  ok(room.room === 3 && room.perSubagentMiB === each / MIB, '容量按可用内存减保留和预留计算')
  ok(mem.subagentMemoryRoom(0, () => 0).room === 0, '容量不为负')

  const piDir = process.env.YAN_PI_DIR
  await mkdir(piDir, { recursive: true })
  await writeFile(join(piDir, 'auth.json'), JSON.stringify({ deepseek: { type: 'api_key', key: 'dummy-key' } }))
  const { SubagentController } = await compile('src/main/subagents.ts')
  const createRpc = () => {
    const rpc = {
      running: false,
      on() { return rpc },
      spawn() { rpc.running = true },
      async command(type) { return type === 'get_state' ? { success: true, data: {} } : { success: true } },
      async close() { rpc.running = false }
    }
    return rpc
  }
  const archive = await mkdtemp(join(tmpdir(), 'inkstone-subagent-memory-'))
  let free = 0
  const ctrl = new SubagentController({
    cwd: archive, archiveDir: archive, createRpc, freeMemory: () => free,
    prepare: async (rootCwd, id, isolation) => ({ isolation, rootCwd, cwd: rootCwd }),
    onChange: () => {}, onFinished: () => {}
  })
  try {
    const denied = await ctrl.start('内存不足任务', 'deepseek/deepseek-chat', 'shared-cwd')
    ok(denied.ok === false && denied.code === 'subagent_memory_low', '内存不足时拒绝启动并带错误码', JSON.stringify(denied))
    ok(ctrl.list().length === 0, '拒绝时不创建子 Agent')
    const confirmed = await ctrl.start('用户确认后的任务', 'deepseek/deepseek-chat', 'shared-cwd', undefined, undefined, { cwd: archive, memoryConfirmed: true })
    ok(confirmed.ok === true, '用户确认后可以启动', confirmed.error ?? '')
    free = 64 * 1024 * MIB
    const enough = await ctrl.start('内存充足任务', 'deepseek/deepseek-chat', 'shared-cwd')
    ok(enough.ok === true, '内存充足时照常启动', enough.error ?? '')
    ok(ctrl.memoryRoom().room > 0, '控制器报告剩余容量')
  } finally {
    await ctrl.stopAll()
    await rm(archive, { recursive: true, force: true })
  }
})
