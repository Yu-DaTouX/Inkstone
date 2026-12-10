import './lib/test-isolate.mjs'
import { createCountingAssertions } from './lib/test-report.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { bundleTest } from './lib/test-bundle.mjs'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const { ok, count: checks } = createCountingAssertions('  ✓ ')

function fakeRpc({ cwd, args }) {
  const handlers = new Map()
  const rpc = {
    cwd,
    args,
    running: false,
    on(event, listener) {
      handlers.set(event, [...(handlers.get(event) ?? []), listener])
      return rpc
    },
    spawn() { rpc.running = true },
    async command() { return { success: true, data: {} } },
    async close() { rpc.running = false }
  }
  return rpc
}

const outDir = await mkdtemp(join(tmpdir(), 'inkstone-subagent-workflow-slots-'))
try {
  const outfile = join(outDir, 'bundle.mjs')
  await bundleTest({ entryPoints: [join(repoRoot, 'src/main/subagents.ts')], outfile, logLevel: 'silent' })
  process.env.YAN_PI_DIR = join(outDir, 'pi-agent')
  process.env.YAN_DATA_DIR = join(outDir, 'yan')
  process.env.YAN_USER_DATA = join(outDir, 'electron')
  const { SubagentController } = await import(pathToFileURL(outfile).href)

  const ctrl = new SubagentController({
    cwd: outDir,
    archiveDir: join(outDir, 'archives'),
    onChange: () => {},
    createRpc: fakeRpc,
    prepare: async (rootCwd, _id, isolation) => ({ isolation, rootCwd, cwd: rootCwd }),
    freeMemory: () => 1024 * 1024 * 1024 * 1024
  })
  try {
    for (let i = 0; i < 24; i += 1) {
      const started = await ctrl.start(`手动 ${i}`, undefined, 'controlled-cwd')
      if (!started.ok) throw new Error(`第 ${i} 个手动子代理未启动：${started.error}`)
    }
    const manual = await ctrl.start('第 25 个手动', undefined, 'controlled-cwd')
    ok(!manual.ok && /同时最多运行 24|At most 24/.test(manual.error ?? ''), '手动派的子代理仍限 24 个', manual.error)

    const workflow = await ctrl.start('工作流子代理', undefined, 'controlled-cwd', undefined, undefined, { cwd: outDir, parentMessageId: 'workflow:wf-5107a0e1' })
    ok(workflow.ok, '工作流子代理不占手动名额，满 24 个时仍能启动')
    ok(ctrl.runningCount === 25, 'runningCount 仍统计全部子代理', String(ctrl.runningCount))

    const stillManual = await ctrl.start('仍是手动', undefined, 'controlled-cwd')
    ok(!stillManual.ok && /当前 24 个|24 running/.test(stillManual.error ?? ''), '工作流子代理不计入手动计数', stillManual.error)
  } finally {
    await ctrl.stopAll()
  }

  const slotsFile = join(outDir, 'slots.mjs')
  await bundleTest({ entryPoints: [join(repoRoot, 'src/main/workflows/slots.ts')], outfile: slotsFile, logLevel: 'silent' })
  const { SlotGate } = await import(pathToFileURL(slotsFile).href)
  let room = 40
  const gate = new SlotGate({ capacity: () => Math.max(24, 30 + room), running: () => 30, pollMs: 10 })
  ok(gate.available() === 40, '动态名额：按内存余量放行，超过 24', String(gate.available()))
  room = 0
  ok(gate.available() === 0, '内存余量为 0 且已超保底时不再放行', String(gate.available()))
  const broken = new SlotGate({ capacity: () => { throw new Error('boom') }, running: () => 0 })
  ok(broken.available() <= 0, '名额计算出错时不放行', String(broken.available()))

  console.log(`subagent-workflow-slots: ${checks()} assertions passed（现场编译、假 RPC、不调用模型）`)
} finally {
  await rm(outDir, { recursive: true, force: true })
}
