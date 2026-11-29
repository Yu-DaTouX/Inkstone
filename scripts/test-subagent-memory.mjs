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

  ok(mem.subagentMemoryShortfall({ freeBytes: reserve + each, pending: [] }) === null, '刚好够一个时放行')
  const short = mem.subagentMemoryShortfall({ freeBytes: reserve + each - 1, pending: [] })
  ok(short && short.needMiB === (reserve + each) / MIB, '差一点时拒绝并给出所需内存')
  ok(mem.subagentMemoryShortfall({ freeBytes: reserve + 2 * each, pending: [each] }) === null, '正在启动的按已占用预留')
  ok(mem.subagentMemoryShortfall({ freeBytes: reserve + 2 * each - 1, pending: [each] }) !== null, '预留后不够就拒绝')
  ok(mem.subagentMemoryShortfall({ freeBytes: Number.NaN, pending: [] }) !== null, '读不到可用内存按不足处理')
  ok(mem.checkSubagentMemory([], true, () => 0) === null, '用户确认后不再检查')
  const message = mem.checkSubagentMemory([], false, () => 0)
  ok(typeof message === 'string' && message.includes('--confirm-memory') && /用户|user/.test(message), '错误提示让模型先问用户并给出确认参数')
  ok(mem.memoryConfirmedParam({ memoryConfirmed: true }) && mem.memoryConfirmedParam({ 'confirm-memory': true }) && mem.memoryConfirmedParam({ 'confirm-memory': 'true' }), '请求文件与命令行参数都能确认')
  ok(!mem.memoryConfirmedParam({}) && !mem.memoryConfirmedParam({ memoryConfirmed: 'yes' }), '缺省或非法值不算确认')
  const withMcp = mem.SUBAGENT_MCP_MEMORY_ESTIMATE_BYTES
  ok(withMcp > each && mem.subagentMemoryEstimate(true) === withMcp && mem.subagentMemoryEstimate(false) === each, '带 MCP 的估算更大')
  ok(mem.subagentMemoryShortfall({ freeBytes: reserve + each, pending: [] }) === null && mem.subagentMemoryShortfall({ freeBytes: reserve + each, pending: [], mcp: true }) !== null, '同样内存够开不带 MCP 的，不够开带 MCP 的')
  ok(mem.subagentMemoryShortfall({ freeBytes: reserve + each + withMcp - 1, pending: [withMcp] })?.needMiB === (reserve + each + withMcp) / MIB, '普通任务不能把带 MCP 的在途任务按普通估值计算')
  ok(mem.subagentMemoryShortfall({ freeBytes: reserve + each + withMcp, pending: [each], mcp: true }) === null, '带 MCP 的请求也不会抬高已经预留的普通任务估值')
  const room = mem.subagentMemoryRoom([withMcp], () => reserve + withMcp + 3 * each + 10)
  ok(room.room === 3 && room.perSubagentMiB === each / MIB, '普通容量减去实际档位的预留')
  ok(room.roomWithMcp === Math.floor(3 * each / withMcp) && room.perSubagentWithMcpMiB === withMcp / MIB, '带 MCP 的容量减去同一笔实际预留')

  const launch = await compile('src/shared/subagent-pi-launch.ts')
  const args = (extra) => launch.subagentPiArgs({ sessionDir: 'S', native: true, readOnly: false, ...extra })
  ok(args({}).includes('--no-mcp'), '普通子 Agent 默认带 --no-mcp')
  ok(!args({ mcp: true }).includes('--no-mcp'), '要 MCP 时不带 --no-mcp')
  ok(args({ readOnly: true }).includes('--no-mcp') && !args({ readOnly: true, mcp: true }).includes('--no-mcp'), '只读子 Agent 同样默认关闭、可打开')

  const wf = await compile('src/main/workflows/agent-options.ts')
  const call = wf.normalizeAgentCall('t', { mcp: true })
  ok(call.options.mcp === true && wf.subagentStartParams(call.prompt, call.options).mcp === true, '工作流 agent() 接受 mcp 并传给子 Agent')
  ok(wf.subagentStartParams('t', wf.normalizeAgentCall('t', {}).options).mcp === undefined, '工作流默认不开 MCP')
  let rejected = false
  try { wf.normalizeAgentCall('t', { mcp: 'yes' }) } catch { rejected = true }
  ok(rejected, '工作流 mcp 只接受布尔值')
  ok(mem.subagentMemoryRoom([], () => 0).room === 0, '容量不为负')

  const piDir = process.env.YAN_PI_DIR
  await mkdir(piDir, { recursive: true })
  await writeFile(join(piDir, 'auth.json'), JSON.stringify({ deepseek: { type: 'api_key', key: 'dummy-key' } }))
  const { SubagentController } = await compile('src/main/subagents.ts')
  const launches = []
  let held
  const createRpc = (input) => {
    launches.push(input?.args ?? [])
    const rpc = {
      running: false,
      on() { return rpc },
      spawn() { rpc.running = true },
      async command(type) {
        if (type !== 'get_state') return { success: true }
        if (held && !input?.args.includes('--no-mcp')) {
          held.starting.resolve()
          await held.ready.promise
        }
        return { success: true, data: {} }
      },
      async close() { rpc.running = false }
    }
    return rpc
  }
  const archive = await mkdtemp(join(tmpdir(), 'inkstone-subagent-memory-'))
  let free = 0
  const ctrl = new SubagentController({
    cwd: archive, archiveDir: archive, createRpc, freeMemory: () => free,
    prepare: async (rootCwd, id, isolation) => {
      await held?.prepare.promise
      return { isolation, rootCwd, cwd: rootCwd }
    },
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
    ok(launches.at(-1).includes('--no-mcp') && !ctrl.list().find((r) => r.id === enough.run.id)?.mcp, '默认启动不带 MCP')
    const withTools = await ctrl.start('要用 MCP 的任务', 'deepseek/deepseek-chat', 'shared-cwd', undefined, undefined, { cwd: archive, mcp: true })
    ok(withTools.ok === true && !launches.at(-1).includes('--no-mcp') && withTools.run.mcp === true, '带 mcp 启动时不加 --no-mcp 并记在记录上', withTools.error ?? '')

    held = { prepare: Promise.withResolvers(), starting: Promise.withResolvers(), ready: Promise.withResolvers() }
    free = reserve + withMcp + each - 1
    const mixed = ctrl.start('正在启动带 MCP 的任务', 'deepseek/deepseek-chat', 'shared-cwd', undefined, undefined, { cwd: archive, mcp: true })
    const second = () => ctrl.start('普通任务', 'deepseek/deepseek-chat', 'shared-cwd')
    ok((await second()).code === 'subagent_memory_low' && ctrl.memoryRoom().room === 0, '准备工作区时已经按 MCP 档预留，普通任务不能抢占')
    held.prepare.resolve()
    await held.starting.promise
    ok((await second()).code === 'subagent_memory_low' && ctrl.memoryRoom().room === 0, '启动进程后保留同样额度，没有少算或重复占用')
    held.ready.resolve()
    ok((await mixed).ok && ctrl.memoryRoom().room >= 1, '进程启动完成后释放估算预留，由系统可用内存反映实际占用')
    held = undefined
  } finally {
    held?.prepare.resolve()
    held?.ready.resolve()
    await ctrl.stopAll()
    await rm(archive, { recursive: true, force: true })
  }
})
