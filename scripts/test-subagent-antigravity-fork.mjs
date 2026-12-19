#!/usr/bin/env node
import './lib/test-isolate.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

// 用假的 AntigravitySubagentRpc 记录构造参数，验证 Antigravity fork 子代理的旁问只读与续接
const FAKE_RPC = `
export class AntigravitySubagentRpc {
  constructor(cwd, modelId, approve, options = {}) {
    this.cwd = cwd
    this.modelId = modelId
    this.approve = approve
    this.options = options
    this.prompts = []
    this.running = false
    this.handlers = new Map()
    this.childId = options.resumeSessionId ?? 'child-acp-' + (globalThis.__agCreated.length + 1)
    globalThis.__agCreated.push(this)
  }
  get antigravitySessionId() { return this.childId }
  on(event, listener) { this.handlers.set(event, [...(this.handlers.get(event) ?? []), listener]); return this }
  spawn() { this.running = true }
  async command(type, payload) {
    if (type === 'get_state') return { success: true, data: { model: { provider: 'antigravity', id: this.modelId } } }
    if (type === 'prompt') this.prompts.push(payload?.message)
    return { success: true }
  }
  async close() { this.running = false }
  emit(event, ...payload) { for (const listener of this.handlers.get(event) ?? []) listener(...payload) }
}
`

const stubAntigravityRpc = {
  name: 'stub-antigravity-subagent-rpc',
  setup(build) {
    build.onResolve({ filter: /\/antigravity-subagent-rpc$/ }, (args) => ({ path: args.path, namespace: 'ag-stub' }))
    build.onLoad({ filter: /.*/, namespace: 'ag-stub' }, () => ({ contents: FAKE_RPC, loader: 'js', resolveDir: process.cwd() }))
  }
}

const MODEL = 'antigravity/flash'

await runSuite(import.meta.url, async (ok, compile) => {
  globalThis.__agCreated = []
  const { SubagentController } = await compile('src/main/subagents.ts', { plugins: [stubAntigravityRpc] })
  const { sideQuestionForkSource } = await compile('src/main/subagent-fork.ts')

  await withTestDir('inkstone-ag-fork-', async (scratch) => {
    const parent = join(scratch, 'parent.jsonl')
    await writeFile(parent, JSON.stringify({ type: 'session', version: 3, id: 'parent-1', timestamp: '2026-12-17T00:00:00.000Z', cwd: scratch }) + '\n')
    const archive = join(scratch, 'archive')
    const approvals = []
    const controller = () => new SubagentController({
      cwd: scratch, archiveDir: archive, parentSessionId: 'parent-1',
      prepare: async (rootCwd, _id, isolation) => ({ isolation, rootCwd, cwd: rootCwd }),
      approveAntigravity: async (request) => { approvals.push(request); return true },
      onChange: () => undefined
    })
    const source = { cwd: scratch, args: [], env: { YAN_PROJECT_ID: 'p' }, sessionFile: parent, model: MODEL, antigravitySessionId: 'parent-acp' }
    const context = { cwd: scratch, parentSessionId: 'parent-1' }
    const settle = async (ctrl, id, rpc) => {
      rpc.emit('event', { type: 'agent_settled', aborted: false })
      for (let i = 0; i < 100 && ctrl.get(id)?.status === 'running'; i += 1) await new Promise((resolve) => setTimeout(resolve, 20))
    }

    // /btw 旁问：Antigravity 不加载 pi 的禁工具扩展，必须走只读规划档并拒绝审批
    const first = controller()
    const side = await first.start('这个函数为什么要加锁？', MODEL, 'shared-cwd', { title: '旁路快问' }, sideQuestionForkSource(source, 'side-question.js'), context)
    ok(side.ok && side.run?.sideQuestion === true, 'Antigravity 旁问作为 fork 子代理启动', side.error)
    const sideRpc = globalThis.__agCreated.at(-1)
    ok(sideRpc.options.readOnly === true, '旁问子代理以只读（规划档）运行')
    ok(sideRpc.options.forkSessionId === 'parent-acp', '旁问从父 Antigravity 会话 fork')
    ok(await sideRpc.approve({ title: '写文件', detail: 'a.ts' }, new AbortController().signal) === false && approvals.length === 0, '旁问的工具审批直接拒绝，不弹给用户')
    await settle(first, side.run.id, sideRpc)

    // 普通 fork 子代理：按共享目录正常读写，审批照常交给用户
    const forked = await first.start('把队列拆成两半', MODEL, 'shared-cwd', { title: 'fork 子代理' }, source, context)
    ok(forked.ok && forked.run?.fork === true, '普通 Antigravity fork 子代理启动', forked.error)
    const forkRpc = globalThis.__agCreated.at(-1)
    ok(forkRpc.options.readOnly === false && forkRpc.options.forkSessionId === 'parent-acp', '普通 fork 不是只读，从父会话 fork')
    ok(await forkRpc.approve({ title: '写文件', detail: 'a.ts' }, new AbortController().signal) === true && approvals.length === 1, '普通 fork 的审批照常交给用户')
    forkRpc.emit('event', { type: 'context_usage', contextUsage: { tokens: 3000, contextWindow: 100000 } })
    const live = first.get(forked.run.id)?.contextUsage
    ok(live?.tokens === 3000 && live.contextWindow === 100000 && Math.round(live.percent) === 3, '运行中收到 Antigravity 上下文用量即更新子代理上下文', JSON.stringify(live))
    const childId = forkRpc.antigravitySessionId
    await settle(first, forked.run.id, forkRpc)
    ok(first.get(forked.run.id)?.status === 'done', 'fork 子代理跑完一轮')

    // 同一进程内续接：带着子代理自己的会话 id，不能再被当成「非 Antigravity 来源」拒绝
    const again = await first.send(forked.run.id, '继续', 'steer', { parentSessionId: 'parent-1', from: 'parent' })
    ok(again.ok, '结束后的 Antigravity fork 子代理可以继续发消息', again.error)
    const resumedRpc = globalThis.__agCreated.at(-1)
    ok(resumedRpc !== forkRpc && resumedRpc.options.resumeSessionId === childId && !resumedRpc.options.forkSessionId, '续接沿用子代理自己的会话，不再从父会话重新 fork')
    await settle(first, forked.run.id, resumedRpc)
    await first.stopAll()

    // 砚重启后续接：历史里只有 forkLaunch，没有子代理会话文件
    const second = controller()
    await second.loadHistory()
    const created = globalThis.__agCreated.length
    const afterRestart = await second.send(forked.run.id, '重启后继续', 'steer', { parentSessionId: 'parent-1', from: 'parent' })
    ok(afterRestart.ok, '重启后仍能续接 Antigravity fork 子代理', afterRestart.error)
    const restartRpc = globalThis.__agCreated.at(-1)
    ok(globalThis.__agCreated.length === created + 1 && restartRpc.options.resumeSessionId === childId, '重启后续接同一个子代理会话')
    await settle(second, forked.run.id, restartRpc)

    // 重启后续接旁问：仍保持只读并拒绝审批
    const sideAgain = await second.send(side.run.id, '再追问一句', 'steer', { parentSessionId: 'parent-1', from: 'user' })
    ok(sideAgain.ok, '重启后可以继续追问旁问', sideAgain.error)
    const sideAgainRpc = globalThis.__agCreated.at(-1)
    ok(sideAgainRpc.options.readOnly === true && await sideAgainRpc.approve({ title: '跑命令', detail: 'rm' }, new AbortController().signal) === false && approvals.length === 1, '续接后的旁问仍然只读并拒绝审批')
    await settle(second, side.run.id, sideAgainRpc)
    await second.stopAll()
  })
})
