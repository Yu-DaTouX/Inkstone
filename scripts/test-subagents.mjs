import './lib/test-isolate.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { pollFor } from './lib/subagent-test-fixtures.mjs'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile, readFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve as resolvePath } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { runSuite } from './lib/test-suite.mjs'

const execFileAsync = promisify(execFile)

function makeRpcFactory() {
  const created = []
  const createRpc = ({ cwd, args }) => {
    const handlers = new Map()
    const rpc = {
      cwd,
      args,
      running: false,
      closed: false,
      on(event, listener) {
        const list = handlers.get(event) ?? []
        list.push(listener)
        handlers.set(event, list)
        return rpc
      },
      spawn() {
        rpc.running = true
      },
      async command(type) {
        if (type === 'get_state') return { success: true, data: {} }
        if (type === 'prompt') return { success: true }
        return { success: true }
      },
      async close() {
        rpc.running = false
        rpc.closed = true
      },
      emit(event, ...payload) {
        for (const listener of handlers.get(event) ?? []) listener(...payload)
      }
    }
    created.push(rpc)
    return rpc
  }
  return { created, createRpc }
}

const fakePrepare = async (rootCwd, id, isolation) => ({ isolation, rootCwd, cwd: rootCwd })

const waitFor = (predicate, timeoutMs = 5000) => pollFor(predicate, timeoutMs)

export async function runSubagentControllerTests(ok, Controller) {
  // 真实可用内存不足时产品会拒绝启动子代理；固定内存值，结果不随本机负载变化（内存保护由 test-subagent-memory 覆盖）
  class SubagentController extends Controller {
    constructor(options) { super({ freeMemory: () => 64 * 1024 ** 3, ...options }) }
  }
  {
    const archive = await mkdtemp(join(tmpdir(), 'inkstone-subagent-send-'))
    const factory = makeRpcFactory(), queued = [], prompts = [], finished = []
    let promptGate = null
    const createRpc = opts => {
      const rpc = factory.createRpc(opts), inner = rpc.command
      rpc.command = async (type, payload, options) => {
        if (type === 'prompt') prompts.push({ rpc, payload })
        if (type === 'prompt' && !payload?.streamingBehavior && promptGate) await promptGate
        if (type === 'prompt' && payload?.streamingBehavior) {
          queued.push(payload)
          return { success: true, data: { disposition: 'queued' } }
        }
        return inner(type, payload, options)
      }
      return rpc
    }
    const ctrl = new SubagentController({ cwd: archive, archiveDir: archive, parentSessionId: 'parent-a', prepare: fakePrepare,
      createRpc, onChange: () => {}, onFinished: run => finished.push(run) })
    try {
      const started = await ctrl.start('原任务', undefined, 'controlled-cwd')
      const id = started.run.id
      ok((await ctrl.send(id, '   ')).ok === false, '空追加被拒绝')
      ok((await ctrl.send(id, '补充', 'steer', { parentSessionId: 'parent-b' })).error?.includes('本会话'), '其他会话不能向它追加')
      ok((await ctrl.send(id, '补充')).error?.includes('本会话'), '主会话来源不带会话身份时也不能追加')
      ok(queued.length === 0, '被拒绝的追加不会发给 pi')
      const steer = await ctrl.send(id, '改查 src/main', 'steer', { parentSessionId: 'parent-a' })
      ok(steer.ok && steer.delivery === 'queued', 'steer 追加送达并标记排队', JSON.stringify(steer))
      ok(queued[0].streamingBehavior === 'steer' && queued[0].message.startsWith('【主会话追加】') && queued[0].message.endsWith('改查 src/main'), '经 prompt 按 steer 排队，并标明来自主会话')
      ok(!/[A-Za-z]/.test(queued[0].message.split('\n\n')[0]), '追加消息的宗主包装不夹英文句子，不把子代理带离任务语言', queued[0].message)
      ok(ctrl.get(id).latestActivity.includes('当前工具结束后'), '活动摘要说明送达时机', ctrl.get(id).latestActivity)
      ok(ctrl.get(id).pendingMessages?.includes('改查 src/main'), '排队中的追加消息立即暴露给消息流展示', JSON.stringify(ctrl.get(id).pendingMessages))
      factory.created[0].emit('event', { type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: queued[0].message }] } })
      ok(!ctrl.get(id).pendingMessages?.length, 'pi 消费并回传 user 消息后清除排队占位，避免重复显示', JSON.stringify(ctrl.get(id).pendingMessages))
      const follow = await ctrl.send(id, '做完再列出测试', 'followUp', { parentSessionId: 'parent-a' })
      ok(follow.ok && queued[1].streamingBehavior === 'followUp', 'follow-up 模式按 followUp 排队')
      factory.created[0].emit('event', { type: 'agent_settled', aborted: false })
      ok(await waitFor(() => ctrl.get(id)?.status === 'done'), '子代理正常结束')
      const noSession = await ctrl.send(id, '接着查', 'steer', { from: 'user' })
      ok(!noSession.ok && noSession.error.includes('会话记录') && factory.created.length === 1, '没有会话记录时不续接', noSession.error)
      const sessionDir = join(archive, 'sessions', id)
      await mkdir(sessionDir, { recursive: true })
      await writeFile(join(sessionDir, 'a.jsonl'), '{}\n')
      const resumed = await ctrl.send(id, '接着查 src/renderer', 'steer', { from: 'user' })
      ok(resumed.ok && resumed.delivery === 'resumed', '结束后再发会续接', JSON.stringify(resumed))
      const second = factory.created[1]
      ok(!!second && second.args.includes('--session') && second.args[second.args.indexOf('--session') + 1] === join(sessionDir, 'a.jsonl'), '续接用原会话文件重新拉起 pi', JSON.stringify(second?.args))
      const resumePrompt = prompts.at(-1)
      ok(resumePrompt.rpc === second && !resumePrompt.payload.streamingBehavior && resumePrompt.payload.message.startsWith('【用户追加】你已经完成过原任务') && resumePrompt.payload.message.endsWith('接着查 src/renderer'), '续接后按新一轮发送，并标明来自用户')
      ok(ctrl.get(id).status === 'running' && !ctrl.get(id).endedAt && !ctrl.get(id).error, '续接后回到运行中并清掉结束状态')
      ok(ctrl.get(id).userMessages?.includes('接着查 src/renderer'), '用户直接追问记录在运行快照中供通知和查询使用', JSON.stringify(ctrl.get(id).userMessages))
      ok(ctrl.get(id).pendingMessages?.includes('接着查 src/renderer'), '续接启动期间待处理追问立即可见', JSON.stringify(ctrl.get(id).pendingMessages))
      second.emit('event', { type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: resumePrompt.payload.message }] } })
      ok(!ctrl.get(id).pendingMessages?.length, '续接消息回传后清除排队占位', JSON.stringify(ctrl.get(id).pendingMessages))
      factory.created[0].emit('exit', 0, null)
      ok(ctrl.get(id).status === 'running', '旧进程迟到的退出事件不影响续接后的运行')
      second.emit('event', { type: 'agent_settled', aborted: false })
      ok(await waitFor(() => ctrl.get(id)?.status === 'done' && finished.filter(run => run.id === id).length === 2), '续接后的结束会再通知一次父会话', String(finished.length))
      ok((await ctrl.send('sub-ffffffff', 'x')).error === '找不到这个子 Agent', '未知 id 报找不到')

      const createdBeforeStop = factory.created.length
      const early = ctrl.send(id, '停掉我', 'steer', { from: 'user' })
      const earlyStop = await ctrl.stop(id)
      const earlyResult = await early
      ok(earlyStop.ok && !earlyResult.ok && earlyResult.error.includes('停止'), '续接刚开始时点停止会取消续接', earlyResult.error)
      ok(factory.created.length === createdBeforeStop && ctrl.get(id).status === 'done', '取消的续接不会拉起进程，也不改状态')

      let openGate = () => {}
      promptGate = new Promise(resolve => { openGate = resolve })
      const slow = ctrl.send(id, '慢一点', 'steer', { from: 'user' })
      ok(await waitFor(() => prompts.at(-1)?.payload.message.endsWith('慢一点')), '续接后的消息已发出')
      await ctrl.stop(id)
      openGate()
      promptGate = null
      const slowResult = await slow
      ok(!slowResult.ok && slowResult.error.includes('没有被处理') && ctrl.get(id).status === 'cancelled', '发送途中被停止时不报送达成功', slowResult.error)

      const clearing = ctrl.send(id, '清理时继续', 'steer', { from: 'user' })
      await ctrl.clearFinished()
      const clearingResult = await clearing
      ok(clearingResult.ok && ctrl.get(id)?.status === 'running', '续接进行中时清理已结束不会把它清掉', JSON.stringify(clearingResult))
      factory.created.at(-1).emit('event', { type: 'agent_settled', aborted: false })
      ok(await waitFor(() => ctrl.get(id)?.status === 'done'), '再次续接后正常结束')

      const tree = await ctrl.start('改代码', undefined, 'worktree')
      factory.created.at(-1).emit('event', { type: 'agent_settled', aborted: false })
      ok(await waitFor(() => ctrl.get(tree.run.id)?.status === 'done'), 'worktree 子代理结束')
      const refused = await ctrl.send(tree.run.id, '再改一点', 'steer', { from: 'user' })
      ok(!refused.ok, '没有可续接工作树的 worktree 子代理不续接', refused.error)
      ok(ctrl.get(tree.run.id).resumable?.ok === false, '快照标明不可续接及原因', JSON.stringify(ctrl.get(tree.run.id).resumable))

      const reopened = new SubagentController({ cwd: archive, archiveDir: archive, prepare: fakePrepare, createRpc, onChange: () => {} })
      await reopened.loadHistory()
      const before = factory.created.length
      const cold = await reopened.send(id, '重启后接着问', 'steer', { parentSessionId: 'parent-a' })
      ok(cold.ok && cold.delivery === 'resumed' && factory.created.length === before + 1, '重启后可从历史续接', JSON.stringify(cold))
      ok(reopened.get(id).transcript.length === ctrl.get(id).transcript.length && reopened.get(id).status === 'running', '历史续接保留原记录')
      factory.created.at(-1).emit('event', { type: 'agent_settled', aborted: false })
      ok(await waitFor(() => reopened.get(id)?.status === 'done'), '历史续接后正常结束')
      const draining = reopened.send(id, '停止全部时续接', 'steer', { from: 'user' })
      ok(reopened.hasActiveParentRun('parent-a', 'r-new'), '历史续派在拉起进程前就恢复父内核保护')
      await reopened.stopAll()
      const drainingResult = await draining
      ok(!drainingResult.ok && reopened.get(id).status !== 'running' && reopened.get(id).status !== 'starting', '停止全部会取消进行中的续接', JSON.stringify({ drainingResult, status: reopened.get(id).status }))
    } finally {
      await ctrl.stopAll()
      await rm(archive, { recursive: true, force: true })
    }
  }

  {
    const archive = await mkdtemp(join(tmpdir(), 'inkstone-subagent-writable-'))
    const factory = makeRpcFactory(), prompts = [], prepared = []
    const createRpc = opts => {
      const rpc = factory.createRpc(opts), inner = rpc.command
      rpc.command = async (type, payload, options) => {
        if (type === 'prompt') prompts.push({ rpc, payload })
        return inner(type, payload, options)
      }
      return rpc
    }
    const prepare = async (rootCwd, id, isolation) => {
      prepared.push(isolation)
      return isolation === 'worktree' ? { isolation, rootCwd, cwd: join(rootCwd, 'wt') } : { isolation, rootCwd, cwd: rootCwd }
    }
    const ctrl = new SubagentController({ cwd: archive, archiveDir: archive, parentSessionId: 'parent-a', prepare, createRpc, onChange: () => {}, readOnlyExtension: '/ext/ro.js' })
    const own = { parentSessionId: 'parent-a' }
    const finish = async (id) => {
      factory.created.at(-1).emit('event', { type: 'agent_settled', aborted: false })
      return waitFor(() => ctrl.get(id)?.status === 'done')
    }
    try {
      const reader = await ctrl.start('只读复核', undefined, 'controlled-cwd')
      const id = reader.run.id
      ok(factory.created[0].args.includes('--tools'), '可写续接：只读子代理启动时限定工具', JSON.stringify(factory.created[0].args))
      const busy = await ctrl.send(id, '开始改', 'steer', { ...own, isolation: 'shared-cwd' })
      ok(!busy.ok && busy.error.includes('运行中') && ctrl.get(id).isolation === 'controlled-cwd', '可写续接：运行中的只读子代理不能切换', busy.error)
      ok(await finish(id), '可写续接：只读子代理结束')
      await mkdir(join(archive, 'sessions', id), { recursive: true })
      await writeFile(join(archive, 'sessions', id, 'a.jsonl'), JSON.stringify({ type: 'session', id: 's1', cwd: archive }) + '\n')
      const shared = await ctrl.send(id, '按结论修改', 'steer', { ...own, isolation: 'shared-cwd' })
      const relaunched = factory.created.at(-1)
      ok(shared.ok && shared.delivery === 'resumed' && ctrl.get(id).isolation === 'shared-cwd', '可写续接：结束后切换成同目录可写', JSON.stringify(shared))
      ok(relaunched.args.includes('--session') && !relaunched.args.includes('--fork'), '可写续接：用原会话重新拉起 pi（目录不变不复制会话）', JSON.stringify(relaunched.args))
      ok(relaunched.args[relaunched.args.indexOf('--tools') + 1] === '+read,+bash,+edit,+write', '可写续接：pi 会沿用会话里记录的只读工具集，需用 +name 补回写工具', JSON.stringify(relaunched.args))
      ok(prompts.at(-1).payload.message.includes('切换为可写') && prompts.at(-1).payload.message.endsWith('按结论修改'), '可写续接：续接消息告知已可修改', prompts.at(-1).payload.message)
      ok(await finish(id), '可写续接：切换后正常结束')
      const again = await ctrl.send(id, '再切一次', 'steer', { ...own, isolation: 'worktree' })
      ok(!again.ok && again.error.includes('只有只读'), '可写续接：已可写的子代理不再切换', again.error)
      const plain = await ctrl.send(id, '接着改', 'steer', own)
      ok(plain.ok && !factory.created.at(-1).args.includes('--tools'), '可写续接：之后的普通续接按会话记录恢复工具，不再加 --tools', JSON.stringify(factory.created.at(-1).args))
      ok(await finish(id), '可写续接：普通续接正常结束')

      const second = await ctrl.start('另一个只读', undefined, 'controlled-cwd')
      ok(await finish(second.run.id), '可写续接：第二个只读子代理结束')
      await mkdir(join(archive, 'sessions', second.run.id), { recursive: true })
      await writeFile(join(archive, 'sessions', second.run.id, 'a.jsonl'), JSON.stringify({ type: 'session', id: 's2', cwd: archive }) + '\n')
      const tree = await ctrl.send(second.run.id, '在工作树里改', 'steer', { ...own, isolation: 'worktree' })
      ok(tree.ok && ctrl.get(second.run.id).isolation === 'worktree' && ctrl.get(second.run.id).cwd === join(archive, 'wt') && prepared.at(-1) === 'worktree', '可写续接：可切换到新建的 worktree', JSON.stringify(tree))
      ok(prompts.at(-1).payload.message.includes('worktree') && factory.created.at(-1).cwd === join(archive, 'wt'), '可写续接：pi 在 worktree 里启动并告知从 HEAD 开始', prompts.at(-1).payload.message)
      const treeArgs = factory.created.at(-1).args
      ok(treeArgs[treeArgs.indexOf('--fork') + 1] === join(archive, 'sessions', second.run.id, 'a.jsonl') && !treeArgs.includes('--session'), '可写续接：换到 worktree 时用 --fork 把会话复制到新目录（pi 按会话头 cwd 运行）', JSON.stringify(treeArgs))
      ok(treeArgs[treeArgs.indexOf('--tools') + 1] === '+read,+bash,+edit,+write', '可写续接：换到 worktree 时同样补回写工具', JSON.stringify(treeArgs))
    } finally {
      await ctrl.stopAll()
      await rm(archive, { recursive: true, force: true })
    }
  }

  {
    const archive = await mkdtemp(join(tmpdir(), 'inkstone-subagent-coalesce-'))
    const factory = makeRpcFactory(), pushed = []
    const ctrl = new SubagentController({ cwd: archive, archiveDir: archive, prepare: fakePrepare,
      createRpc: factory.createRpc, onChange: run => pushed.push(JSON.parse(JSON.stringify(run))) })
    try {
      const a = await ctrl.start('stream A', undefined, 'controlled-cwd')
      const b = await ctrl.start('stream B', undefined, 'controlled-cwd')
      ctrl.watch([a.run.id])
      const send = (rpc, type, text) => rpc.emit('event', { type, message: { role: 'assistant', content: [{ type: 'text', text }] } })
      const delta = (rpc, text) => rpc.emit('event', { type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text } })
      send(factory.created[0], 'message_start', '')
      send(factory.created[1], 'message_start', '')
      const initial = pushed.length
      let accA = ''
      let accB = ''
      for (let i = 0; i < 40; i++) {
        const chunkA = `A-${i}中文🖋️`
        const chunkB = `B-${i}`
        delta(factory.created[0], chunkA)
        delta(factory.created[1], chunkB)
        accA += chunkA
        accB += chunkB
      }
      ok(pushed.length === initial, '流式突发不逐token推送完整快照')
      ok(ctrl.get(a.run.id).transcript.at(-1).text === accA, '主动读取不等待推送计时器，真实 1.4.0 增量形状能即时读到')
      await new Promise(done => setTimeout(done, 55))
      ok(pushed.length === initial + 1 && pushed.at(-1).id === a.run.id, '打开记录面板的运行按帧合并为一个推送，没打开的还在等')
      await new Promise(done => setTimeout(done, 260))
      ok(pushed.length === initial + 2 && pushed.at(-1).id === b.run.id, '两个运行分别合并为一个推送')
      ok(pushed.filter(run => run.id === a.run.id).at(-1).transcript.at(-1).text === accA, '合并推送保留完整中文emoji')
      ok(pushed.filter(run => run.id === b.run.id).at(-1).transcript.at(-1).text === accB, '并行运行不串流式内容')
      delta(factory.created[0], '待结束')
      send(factory.created[0], 'message_end', '最终全文')
      ok(pushed.at(-1).transcript.at(-1).text === '最终全文', '消息结束立即替换为权威全文，覆盖掉增量拼出来的内容')
      const ended = pushed.length
      await new Promise(done => setTimeout(done, 300))
      ok(pushed.length === ended, '结束后没有旧计时器重复推送')
      delta(factory.created[1], '工具前最新正文')
      accB += '工具前最新正文'
      factory.created[1].emit('event', { type: 'tool_execution_start', toolName: 'read' })
      ok(pushed.at(-1).toolCalls === 1 && pushed.at(-1).transcript.at(-1).text === accB, '工具开始立即携带最新正文推送')
      delta(factory.created[1], '停止前最新正文')
      accB += '停止前最新正文'
      await ctrl.stop(b.run.id)
      ok(pushed.at(-1).status === 'cancelled' && pushed.at(-1).transcript.at(-1).text === accB, '停止立即推送并保留最新正文')
      const stopped = pushed.length
      await new Promise(done => setTimeout(done, 300))
      ok(pushed.length === stopped, '停止清理待推送计时器')
      await ctrl.clearFinished()
      ok(ctrl.get(b.run.id) === undefined, '停止记录显式清除后不反弹')
    } finally {
      await ctrl.stopAll()
      await rm(archive, { recursive: true, force: true })
    }
  }

  {
    await withTestDir('inkstone-subagent-history-', async (archive) => {
      const factory = makeRpcFactory()
      let finished = 0, restoredNotifications = 0, restoredRpc = 0
      const ctrl = new SubagentController({ cwd: 'C:/history-project', parentSessionId: 'history-parent', parentRunId: 'r-old',
        parentMessageId: 'history-message', projectId: 'history-project', archiveDir: archive, prepare: fakePrepare,
        createRpc: opts => {
          const rpc = factory.createRpc(opts), inner = rpc.command
          rpc.command = async type => type === 'get_state'
            ? { success: true, data: { thinkingLevel: 'low' } }
            : type === 'get_session_stats'
              ? { success: true, data: { contextUsage: { tokens: 2000, contextWindow: 10000, percent: 20 } } }
              : inner(type)
          return rpc
        }, onChange: () => {}, onFinished: () => { finished++ } })
      const started = await ctrl.start('持久化调用记录', 'openai-codex/gpt-6.1-sol', 'controlled-cwd')
      ok(started.ok, '历史回归：假 RPC 子代理成功启动')
      ok(ctrl.hasActiveParentRun('history-parent', 'r-new'), '运行中的子代理按父会话ID保护回收')
      ok(ctrl.hasActiveParentRun(undefined, 'r-old'), '运行中的子代理兼容按父实例ID保护')
      ok(!ctrl.hasActiveParentRun('unrelated', 'r-unrelated'), '子代理归属不保护无关会话')
      const id = started.run.id, rpc = factory.created[0]
      rpc.emit('event', { type: 'tool_execution_start', toolName: 'read', toolCallId: 'saved-call' })
      rpc.emit('event', { type: 'message_end', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'saved-call', name: 'read', arguments: { path: 'example.ts' } }] } })
      rpc.emit('event', { type: 'message_end', message: { role: 'toolResult', toolCallId: 'saved-call', toolName: 'read', content: [{ type: 'text', text: 'saved tool result' }] } })
      rpc.emit('event', { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '保存后的最终回复' }] } })
      rpc.emit('event', { type: 'agent_settled' })
      ok(await waitFor(() => finished === 1), '历史回归：结束收口落盘后通知一次')
      ok(!ctrl.hasActiveParentRun('history-parent', 'r-old'), '已收尾的内存记录不再保护父内核')
      await ctrl.stopAll()
      const disk = JSON.parse(await readFile(join(archive, `${id}.json`), 'utf8'))
      ok(disk.transcript[0].toolCalls[0].output === 'saved tool result', '磁盘快照包含回填后的调用结果')
      ok(disk.model === 'openai-codex/gpt-6.1-sol' && disk.thinkingLevel === 'low' && disk.contextUsage.tokens === 2000, '模型、思考和原生上下文同时持久化')
      const activeSince = disk.startedAt + 1
      await writeFile(join(archive, `${id}.json`), JSON.stringify({ ...disk, fork: true, sideQuestion: true, activeSince, activeMs: 123 }))
      const restarted = () => new SubagentController({ cwd: 'C:/other-current-project', archiveDir: archive,
        createRpc: () => { restoredRpc++; throw new Error('历史不得创建进程') }, onChange: () => {},
        onFinished: () => { restoredNotifications++ } })
      const restored = restarted()
      await Promise.all([restored.loadHistory(), restored.loadHistory()])
      const lite = restored.list()[0]
      ok(lite?.transcriptOmitted === true && lite.transcript.length === 0 && restored.get(id)?.transcript.length === 0, '历史列表只常驻元数据，不带完整对话')
      ok(lite?.sideQuestion === true && lite.activeSince === activeSince && lite.activeMs === 123, '重启保留侧问标记和累计活跃计时')
      ok(lite?.result?.summary === '保存后的最终回复', '历史元数据保留结论摘要', lite?.result?.summary)
      const history = await restored.getFull(id)
      ok(restored.list().length === 1 && history?.transcript[0].toolCalls[0].output === 'saved tool result', '新控制器读回调用及结果，不重复加载')
      ok(history?.transcript.at(-1).text === '保存后的最终回复', '重启后最终回复仍可查看')
      ok(history?.parentSessionId === 'history-parent' && history.parentMessageId === 'history-message' && history.cwd === 'C:/history-project', '历史保持原父会话、消息和工作目录，不归给当前项目')
      ok(history?.transcriptOmitted === undefined, '按需读取的完整记录不带省略标记')
      ok(!restored.hasActiveParentRun('history-parent', 'r-new'), '恢复已结束历史也不保护父内核')
      await restored.stopAll()
      ok(restored.runningCount === 0 && restoredRpc === 0 && restoredNotifications === 0, '恢复历史不占槽、不启动进程、不重发通知')
      await restored.clearFinished()
      ok(restored.list().length === 0 && existsSync(join(archive, `${id}.json`)), '清除只隐藏历史，原调用快照仍保留')
      const hiddenDisk = JSON.parse(await readFile(join(archive, `${id}.json`), 'utf8'))
      ok(hiddenDisk.hidden === true && hiddenDisk.transcript.at(-1)?.text === '保存后的最终回复' && hiddenDisk.transcriptOmitted === undefined, '用元数据隐藏历史时磁盘对话不丢失')
      const cleared = restarted()
      await cleared.loadHistory()
      ok(cleared.list().length === 0, '显式清除的已完成任务重启后不会重新出现')

      const legacy = { id: 'sub-legacy', task: '旧版任务', rootCwd: 'C:/legacy', parentSessionId: 'legacy-parent',
        isolation: 'controlled-cwd', status: 'done', startedAt: 100, endedAt: 200, review: 'none' }
      await writeFile(join(archive, 'sub-legacy.json'), JSON.stringify(legacy))
      await writeFile(join(archive, 'sub-broken.json'), '{broken')
      const session = join(archive, 'sessions', 'sub-legacy')
      await mkdir(session, { recursive: true })
      const entries = [
        { type: 'session', id: 'native-history', cwd: 'C:/legacy' },
        { type: 'message', id: 'native-call', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'legacy-call', name: 'read', arguments: { path: 'legacy.ts' } }] } },
        { type: 'message', id: 'native-result', message: { role: 'toolResult', toolCallId: 'legacy-call', toolName: 'read', content: [{ type: 'text', text: 'legacy result' }] } },
        { type: 'message', id: 'native-final', message: { role: 'assistant', model: 'gpt-6-luna', content: [{ type: 'text', text: '旧记录最终回复' }] } }
      ]
      const native = entries.map(entry => JSON.stringify(entry)).join('\n') + '\n'
      await writeFile(join(session, 'session.jsonl'), native)
      const old = restarted()
      await old.loadHistory()
      const legacyFull = await old.getFull('sub-legacy')
      ok(old.list().length === 1 && legacyFull?.transcript[0].toolCalls[0].output === 'legacy result', '旧版摘要从本任务 pi 会话补回工具结果，损坏的其他摘要不遮掉历史')
      ok(old.get('sub-legacy')?.toolCalls === 1 && legacyFull?.transcript.at(-1).text === '旧记录最终回复', '旧记录恢复调用计数和最终回复')
      ok(old.get('sub-legacy')?.model === 'gpt-6-luna', '旧记录模型从原生助手消息恢复，不猜测提供商')
      ok(await readFile(join(session, 'session.jsonl'), 'utf8') === native, '兼容恢复不改写原生会话')
      await writeFile(join(archive, 'sub-interrupted.json'), JSON.stringify({ ...legacy, id: 'sub-interrupted', status: 'running', transcript: [], toolCalls: 0 }))
      await mkdir(join(archive, 'sessions', 'sub-interrupted'), { recursive: true })
      await writeFile(join(archive, 'sessions', 'sub-interrupted', 'session.jsonl'), native)
      const interrupted = restarted()
      await interrupted.loadHistory()
      ok(interrupted.get('sub-interrupted')?.status === 'cancelled' && interrupted.get('sub-interrupted')?.endReason === 'interrupted', '异常退出的旧运行如实显示中断，不误报正在执行')
      ok((await interrupted.getFull('sub-interrupted'))?.transcript[0].toolCalls[0].output === 'legacy result' && interrupted.get('sub-interrupted')?.toolCalls === 1, '中断时空快照也从原生会话恢复，不继承过期调用计数')
      ok(interrupted.runningCount === 0 && restoredRpc === 0 && restoredNotifications === 0, '旧记录和中断记录均不重新执行或通知')
    })
  }
  {
    await withTestDir('inkstone-subagent-start-save-', async (archive) => {
      for (const blockWrite of [1, 2]) {
        const factory = makeRpcFactory()
        let release, blocked = false, spawns = 0, prompts = 0
        const gate = new Promise(resolve => { release = resolve })
        const ctrl = new SubagentController({ cwd: 'C:/save-race', archiveDir: archive, prepare: fakePrepare, onChange: () => {},
          createRpc: opts => {
            const rpc = factory.createRpc(opts), spawn = rpc.spawn, command = rpc.command
            rpc.spawn = () => { spawns++; spawn() }
            rpc.command = async type => { if (type === 'prompt') prompts++; return command(type) }
            return rpc
          } })
        const save = ctrl.history.save.bind(ctrl.history)
        let writes = 0
        ctrl.history.save = async (...args) => {
          const wait = ++writes === blockWrite
          await save(...args)
          if (wait) { blocked = true; await gate }
        }
        const pending = ctrl.start('保存时停止', undefined, 'controlled-cwd')
        ok(await waitFor(() => blocked), '起始快照保存后的 await 边界可以接收停止')
        const id = ctrl.list()[0].id
        await ctrl.stop(id)
        release()
        const started = await pending
        ok(!started.ok && ctrl.get(id)?.status === 'cancelled' && spawns === blockWrite - 1 && prompts === 0, `第 ${blockWrite} 次保存期间停止后不再拉起进程或继续派活`)
        const restored = new SubagentController({ cwd: 'C:/other', archiveDir: archive, onChange: () => {} })
        await restored.loadHistory()
        ok(restored.get(id)?.status === 'cancelled', '停止快照不会被迟到的起始写入盖回运行状态')
      }
    })
  }

  {
    let release
    const gate = new Promise((resolve) => {
      release = resolve
    })
    const factory = makeRpcFactory()
    const ctrl = new SubagentController({
      cwd: 'C:/proj-a',
      createRpc: factory.createRpc,
      onChange: () => {},
      prepare: async (rootCwd, id, isolation) => {
        await gate
        return { isolation, rootCwd, cwd: rootCwd }
      }
    })
    const pending = Array.from({ length: 25 }, (_, i) => ctrl.start(`任务 ${i + 1}`))
    ok(ctrl.runningCount === 24, '准备期间预占24个名额')
    release()
    const results = await Promise.all(pending)
    const accepted = results.filter((r) => r.ok)
    const rejected = results.filter((r) => !r.ok)
    ok(accepted.length === 24, '并发启动时24个通过（槽位在准备隔离区前就占住）', `通过=${accepted.length}`)
    ok(rejected.length === 1, '第25个并发请求被拒绝', `拒绝=${rejected.length}`)
    ok(/最多运行 24 个子 Agent（当前 24 个）/.test(rejected[0]?.error ?? ''), '拒绝理由说明并发上限和当前占用的名额', JSON.stringify(rejected[0]?.error))
    await ctrl.stop(accepted[0].run.id)
    ok((await ctrl.start('释放后补位')).ok && ctrl.runningCount === 24, '停止后可补回一个名额')
    await ctrl.stopAll()
    ok(ctrl.runningCount === 0, '停止全部后名额归零')
  }

  {
    let release
    const gate = new Promise(resolve => { release = resolve })
    const factory = makeRpcFactory()
    const ctrl = new SubagentController({ cwd: 'C:/staggered', onChange: () => {}, prepare: fakePrepare,
      createRpc: opts => {
        const rpc = factory.createRpc(opts), command = rpc.command
        rpc.command = async type => { if (type === 'get_state') await gate; return command(type) }
        return rpc
      } })
    const first = Array.from({ length: 5 }, () => ctrl.start('第一批'))
    try {
      ok(await waitFor(() => factory.created.length === 5 && ctrl.list().length === 5), '第一批已进入启动等待')
      ok(ctrl.runningCount === 5, '已登记的启动任务不再重复计入准备名额')
      const second = Array.from({ length: 19 }, () => ctrl.start('第二批'))
      ok(!(await ctrl.start('超额')).ok, '交错启动仍拒绝第25个任务')
      release()
      ok((await Promise.all([...first, ...second])).every(result => result.ok) && ctrl.runningCount === 24, '两批共24个均可启动')
    } finally {
      release()
      await Promise.all(first)
      await ctrl.stopAll()
    }
  }

  {
    let release
    const gate = new Promise((resolve) => {
      release = resolve
    })
    const factory = makeRpcFactory()
    const ctrl = new SubagentController({
      cwd: 'C:/proj-a',
      parentSessionId: 'sess-a',
      parentRunId: 'r1',
      createRpc: factory.createRpc,
      onChange: () => {},
      prepare: async (rootCwd, id, isolation) => {
        await gate
        return { isolation, rootCwd, cwd: rootCwd }
      }
    })
    const started = ctrl.start('准备期间切会话')
    ctrl.setContext({ cwd: 'C:/proj-b', parentSessionId: 'sess-b', parentRunId: 'r2' })
    release()
    const res = await started
    ok(res.ok === true, '准备期间切会话不影响已发起的子代理', res.error ?? '')
    ok(res.run?.cwd === 'C:/proj-a', '子代理仍用发起时的 cwd', res.run?.cwd)
    ok(factory.created[0]?.cwd === 'C:/proj-a', 'pi 进程也在发起时的 cwd 启动')
    ok(res.run?.parentSessionId === 'sess-a', '父会话身份与 cwd 来自同一代次', res.run?.parentSessionId)
    ok(res.run?.parentRunId === 'r1', '父 runner 身份同样是发起时的')
    await ctrl.stopAll()
  }

  {
    const factory = makeRpcFactory()
    const ctrl = new SubagentController({
      cwd: 'C:/proj-a',
      createRpc: factory.createRpc,
      onChange: () => {},
      prepare: fakePrepare
    })
    ctrl.setContext({ cwd: 'C:/proj-a', parentSessionId: '01a14877-aaaa', parentRunId: 'r1', parentGeneration: 3, parentMessageId: 'm1', projectId: 'p1' })
    ctrl.setContext({ cwd: 'C:/proj-b' })
    const res = await ctrl.start('没有父会话的派发')
    ok(res.ok === true, '无父会话上下文也能派发', res.error ?? '')
    ok(res.run?.parentSessionId === undefined, '上一次的父会话不残留到新派发', res.run?.parentSessionId)
    ok(res.run?.parentRunId === undefined && res.run?.parentGeneration === undefined, '上一次的父 runner 与代次不残留')
    ok(res.run?.parentMessageId === undefined && res.run?.projectId === undefined, '上一次的消息与项目归属不残留')
    await ctrl.stopAll()
  }

  {
    const factory = makeRpcFactory()
    const ctrl = new SubagentController({
      cwd: 'C:/proj-a',
      createRpc: factory.createRpc,
      onChange: () => {},
      prepare: fakePrepare
    })
    const res = await ctrl.start('只读审查', undefined, 'controlled-cwd')
    ok(res.ok === true, '只读子代理可以启动', res.error ?? '')
    const args = factory.created[0]?.args ?? []
    ok(args.includes('--no-extensions'), '子代理关闭用户扩展自动发现', JSON.stringify(args))
    ok(args.includes('--session-dir') && !args.includes('--no-session'), '子代理使用独立原生会话目录', JSON.stringify(args))
    ok(args.includes('--no-skills'), '子代理关闭用户 Skill 自动发现', JSON.stringify(args))
    const at = args.indexOf('--tools')
    ok(at >= 0, '只读子代理把工具白名单交给 pi（--tools）', JSON.stringify(args))
    ok(args[at + 1] === 'read,grep,find,ls', '白名单只含只读工具', args[at + 1])
    ok(!args.includes('write') && !args.includes('edit') && !args.includes('bash'), '白名单里没有写入类工具')
    await ctrl.stopAll()
  }

  {
    const factory = makeRpcFactory()
    const ctrl = new SubagentController({
      cwd: 'C:/proj-a',
      createRpc: factory.createRpc,
      onChange: () => {},
      prepare: fakePrepare
    })
    const res = await ctrl.start('看看工具调用', undefined, 'controlled-cwd')
    const id = res.run?.id
    const rpc = factory.created[0]
    ok(!!id && !!rpc, '拿到 run 与假 rpc')
    rpc.emit('event', {
      type: 'message_end',
      message: {
        role: 'assistant',
        id: 'm1',
        content: [{ type: 'toolCall', id: 'tc1', name: 'write', arguments: { path: 'x.txt' } }]
      }
    })
    const one = ctrl.get(id)
    ok(one?.transcript.length === 1, '工具调用先落成一条消息', `条数=${one?.transcript.length}`)
    ok(one?.transcript[0].toolCalls?.[0]?.status === 'ok', '未收到结果前是历史默认状态')

    rpc.emit('event', {
      type: 'message_end',
      message: {
        role: 'toolResult',
        id: 'r1',
        toolCallId: 'tc1',
        toolName: 'write',
        isError: true,
        content: [{ type: 'text', text: 'Tool write not found' }]
      }
    })
    const two = ctrl.get(id)
    ok(two?.transcript.length === 1, '结果回填到原调用，没有新增一条消息', `条数=${two?.transcript.length}`)
    ok(
      two?.transcript[0].toolCalls?.[0]?.status === 'error',
      '调用状态反映真实结果（error）',
      two?.transcript[0].toolCalls?.[0]?.status
    )
    ok(/not found/.test(two?.transcript[0].toolCalls?.[0]?.output ?? ''), '输出也挂在同一个调用上')
    await ctrl.stopAll()
  }

  {
    const factory = makeRpcFactory()
    const ctrl = new SubagentController({
      cwd: 'C:/proj-a',
      createRpc: factory.createRpc,
      onChange: () => {},
      prepare: fakePrepare
    })
    const res = await ctrl.start('统计用量', undefined, 'controlled-cwd')
    const id = res.run?.id
    const rpc = factory.created[0]
    const usage = (input, output) => ({
      input,
      output,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: input + output,
      cost: { total: 0 }
    })
    rpc.emit('event', { type: 'message_start', message: { role: 'assistant', content: [], usage: usage(10, 5) } })
    rpc.emit('event', {
      type: 'message_update',
      usage: usage(100, 50),
      assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: '' }
    })
    rpc.emit('event', {
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }], usage: usage(100, 50) }
    })
    const run = ctrl.get(id)
    ok(run?.usage?.input === 100 && run?.usage?.output === 50, '流式→final 只算 final，不翻倍', JSON.stringify(run?.usage))
    ok(run?.usage?.reportedMessages === 1, 'reportedMessages 为消息数')

    rpc.emit('event', { type: 'message_start', message: { role: 'assistant', content: [], usage: usage(7, 3) } })
    rpc.emit('event', {
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'text', text: 'ok2' }], usage: usage(7, 3) }
    })
    ok(ctrl.get(id)?.usage?.input === 107, '不同消息相加')
    await ctrl.stopAll()
  }

  {
    const factory = makeRpcFactory()
    const ctrl = new SubagentController({ cwd: 'C:/proj-a', createRpc: factory.createRpc, onChange: () => {}, prepare: fakePrepare })
    const res = await ctrl.start('上下文快照', undefined, 'controlled-cwd')
    const rpc = factory.created[0]
    const command = rpc.command.bind(rpc)
    let releaseOld
    let queries = 0
    rpc.command = async type => {
      if (type !== 'get_session_stats') return command(type)
      queries++
      if (queries === 1) return new Promise(resolve => { releaseOld = resolve })
      return { success: true, data: { contextUsage: { tokens: 2000, contextWindow: 8000 } } }
    }
    const end = () => rpc.emit('event', { type: 'message_end', message: {
      role: 'assistant', content: [{ type: 'text', text: 'snapshot' }],
      usage: { input: 50_000, output: 100, cacheRead: 0, cacheWrite: 0, totalTokens: 50_100, cost: { total: 0 } }
    } })
    end()
    end()
    ok(await waitFor(() => ctrl.get(res.run.id)?.contextUsage?.tokens === 2000), '助手结束后采集 pi 原生上下文快照')
    ok(ctrl.get(res.run.id)?.usage?.totalTokens === 100_200, '上下文占用不取累计调用 token')
    releaseOld({ success: true, data: { contextUsage: { tokens: 7000, contextWindow: 8000 } } })
    await new Promise(resolve => setTimeout(resolve, 0))
    ok(ctrl.get(res.run.id)?.contextUsage?.tokens === 2000, '迟到的旧上下文响应不覆盖新值')
    ok(ctrl.get(res.run.id)?.contextUsage?.percent === 25, '上下文快照携带窗口占比')
    rpc.command = async type => type === 'get_session_stats' ? { success: false, error: 'unsupported' } : command(type)
    end()
    await new Promise(resolve => setTimeout(resolve, 0))
    ok(ctrl.get(res.run.id)?.contextUsage?.tokens === 2000, '原生查询失败保留最后快照，不用累计值替代')
    await ctrl.stopAll()
  }

  {
    const factory = makeRpcFactory()
    const ctrl = new SubagentController({
      cwd: 'C:/proj-a',
      createRpc: factory.createRpc,
      onChange: () => {},
      prepare: fakePrepare
    })
    const res = await ctrl.start('跑完就收进程', undefined, 'controlled-cwd')
    const rpc = factory.created[0]
    rpc.emit('event', { type: 'agent_settled' })
    const closed = await waitFor(() => rpc.closed === true)
    ok(closed, '任务结束后 pi 子进程被关掉（否则泄漏进程，worktree 也删不掉）')
    ok(ctrl.get(res.run?.id)?.status === 'done', '关进程不影响终态判定')
    await ctrl.stopAll()
  }

  {
    const factory = makeRpcFactory()
    const ctrl = new SubagentController({
      cwd: 'C:/proj-a',
      createRpc: factory.createRpc,
      onChange: () => {},
      prepare: fakePrepare
    })
    const res = await ctrl.start('模型会失败', undefined, 'controlled-cwd')
    const rpc = factory.created[0]
    rpc.emit('event', {
      type: 'message_end',
      message: { role: 'assistant', id: 'm1', content: [], stopReason: 'error', errorMessage: 'WebSocket closed 1012' }
    })
    rpc.emit('event', { type: 'agent_settled' })
    await new Promise((r) => setTimeout(r, 20))
    const resuming = ctrl.get(res.run?.id)
    ok(resuming?.status === 'running' && resuming?.recovery?.resumed === true, '暂态错误且未重试时先自动续跑一次', JSON.stringify({ status: resuming?.status, recovery: resuming?.recovery }))
    rpc.emit('event', {
      type: 'message_end',
      message: { role: 'assistant', id: 'm2', content: [], stopReason: 'error', errorMessage: 'WebSocket closed 1012' }
    })
    rpc.emit('event', { type: 'agent_settled' })
    const run = ctrl.get(res.run?.id)
    ok(run?.status === 'error', '模型报错时终态是 error（不是 done）', String(run?.status))
    ok(run?.latestActivity === '自动续跑 1 次后仍失败', '续跑后仍失败的终态文案', String(run?.latestActivity))
    ok(/服务重启/.test(run?.error ?? '') && /WebSocket closed 1012/.test(run?.error ?? ''), '子代理错误保留服务商原文与可读原因', JSON.stringify(run?.error))
    ok(run?.latestActivity !== '已完成', '列表里的活动也不是「已完成」', String(run?.latestActivity))
    await ctrl.stopAll()
  }

  {
    const factory = makeRpcFactory()
    const ctrl = new SubagentController({
      cwd: 'C:/proj-a',
      createRpc: factory.createRpc,
      onChange: () => {},
      prepare: fakePrepare
    })
    const res = await ctrl.start('正常空回复', undefined, 'controlled-cwd')
    const rpc = factory.created[0]
    rpc.emit('event', {
      type: 'message_end',
      message: { role: 'assistant', id: 'm1', content: [], stopReason: 'stop' }
    })
    rpc.emit('event', { type: 'agent_settled' })
    const run = ctrl.get(res.run?.id)
    ok(run?.status === 'done', 'stopReason=stop 时终态仍是 done', String(run?.status))
    ok(!run?.error, '对照下没有 error', JSON.stringify(run?.error))
    await ctrl.stopAll()
  }

  {
    const created = []
    const createRpc = ({ cwd, args }) => {
      const handlers = new Map()
      const rpc = {
        cwd,
        args,
        running: false,
        closed: false,
        on(event, listener) {
          const list = handlers.get(event) ?? []
          list.push(listener)
          handlers.set(event, list)
          return rpc
        },
        spawn() {},
        async command() {
          return { success: true }
        },
        async close() {
          rpc.closed = true
        },
        emit(event, ...payload) {
          for (const listener of handlers.get(event) ?? []) listener(...payload)
        }
      }
      created.push(rpc)
      return rpc
    }
    const ctrl = new SubagentController({
      cwd: 'C:/proj-a',
      createRpc,
      onChange: () => {},
      prepare: fakePrepare
    })
    const res = await ctrl.start('pi 起不来', undefined, 'controlled-cwd')
    ok(res.ok === false, '起不来时 start 返回失败而不是假装启动成功', JSON.stringify(res.error))
    ok(/启动超时/.test(res.error ?? ''), '错误说的是启动超时', JSON.stringify(res.error))
    const run = ctrl.list().find((r) => r.task === 'pi 起不来')
    ok(run?.status === 'error', 'run 停在 error（不留在「运行中」）', String(run?.status))
    ok(created[0]?.closed === true, '起不来的进程也被 close 掉')
    await ctrl.stopAll()
  }

  {
    const factory = makeRpcFactory()
    const overtime = []
    const ctrl = new SubagentController({
      cwd: 'C:/proj-a',
      createRpc: factory.createRpc,
      onChange: () => {},
      onOvertime: (run, minutes) => overtime.push({ id: run.id, minutes }),
      prepare: fakePrepare
    })
    process.env.YAN_SUBAGENT_TIMEOUT_MS = '200'
    process.env.YAN_SUBAGENT_GRACE_MS = '150'
    const res = await ctrl.start('挂着不动', undefined, 'controlled-cwd')
    const rpc = factory.created[0]
    const id = res.run?.id ?? ''
    try {
      ok(await waitFor(() => overtime.length === 1, 3000), '到了设定的总时长：通知主会话一次', JSON.stringify(overtime))
      await new Promise((r) => setTimeout(r, 500))
      const run = ctrl.get(id)
      ok(overtime.length === 1 && overtime[0].id === id, '超时后不重复通知', JSON.stringify(overtime))
      ok(run?.status === 'running' && !run?.wrapUp && rpc?.closed !== true, '超过总时长后子代理继续运行，不收尾也不关进程', JSON.stringify({ status: run?.status, wrapUp: run?.wrapUp, closed: rpc?.closed }))
      ok(/已告知主会话/.test(run?.progressWarning ?? ''), '界面说明已超过设定时长并已告知主会话', String(run?.progressWarning))
    } finally {
      delete process.env.YAN_SUBAGENT_TIMEOUT_MS
      delete process.env.YAN_SUBAGENT_GRACE_MS
    }
    await ctrl.stopAll()
  }

  {
    const factory = makeRpcFactory()
    const steers = []
    const ctrl = new SubagentController({
      cwd: 'C:/proj-a',
      createRpc: (opts) => {
        const rpc = factory.createRpc(opts)
        const inner = rpc.command
        rpc.command = async (type, payload) => {
          if (type === 'steer') steers.push(payload)
          return inner(type, payload)
        }
        return rpc
      },
      onChange: () => {},
      prepare: fakePrepare
    })
    process.env.YAN_SUBAGENT_TIMEOUT_MS = '150'
    process.env.YAN_SUBAGENT_GRACE_MS = '4000'
    const res = await ctrl.start('干到一半', undefined, 'controlled-cwd')
    const rpc = factory.created[0]
    const id = res.run?.id ?? ''
    try {
      ok(await waitFor(() => !!ctrl.get(id)?.progressWarning, 3000), '到点后标出已超过设定时长')
      await new Promise((r) => setTimeout(r, 300))
      ok(steers.length === 0, '到点不向子代理插话催收尾', JSON.stringify(steers))
      rpc.emit('event', { type: 'message_start', message: { role: 'assistant', content: [{ type: 'text', text: '全部做完。' }] } })
      rpc.emit('event', { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '全部做完。' }], stopReason: 'stop' } })
      rpc.emit('event', { type: 'agent_settled' })
      ok(await waitFor(() => ctrl.get(id)?.status === 'done', 5000), '超过设定时长后自己做完按完成落')
      ok(ctrl.get(id)?.endReason === 'completed', '结束原因是正常完成，不记成超时', String(ctrl.get(id)?.endReason))
    } finally {
      delete process.env.YAN_SUBAGENT_TIMEOUT_MS
      delete process.env.YAN_SUBAGENT_GRACE_MS
    }
    await ctrl.stopAll()
  }

  {
    const factory = makeRpcFactory()
    const ctrl = new SubagentController({
      cwd: 'C:/proj-a',
      createRpc: factory.createRpc,
      onChange: () => {},
      prepare: fakePrepare
    })
    process.env.YAN_SUBAGENT_IDLE_MS = '300'
    process.env.YAN_SUBAGENT_GRACE_MS = '200'
    const res = await ctrl.start('慢但有进展', undefined, 'controlled-cwd')
    const rpc = factory.created[0]
    const id = res.run?.id ?? ''
    try {
      ok(ctrl.runs.get(id).totalMs === undefined, '默认没有总时长上限')
      ctrl.runs.get(id).startedAt = Date.now() - 40 * 60_000
      for (let i = 0; i < 4; i += 1) {
        await new Promise((r) => setTimeout(r, 150))
        rpc.emit('event', { type: 'tool_execution_start', toolName: 'read' })
      }
      ok(ctrl.get(id)?.status === 'running' && !ctrl.get(id)?.wrapUp, '持续有动静时不算空闲超时（共 600ms > 300ms 上限）')
      ok(ctrl.get(id)?.toolCalls === 4, '记下已发起的工具调用次数', String(ctrl.get(id)?.toolCalls))
      ctrl.onWatch(ctrl.runs.get(id))
      ok(!ctrl.get(id)?.wrapUp, '持续进展超过旧30分钟期限也不会被截断')
      ok(await waitFor(() => !!ctrl.get(id)?.wrapUp, 3000), '停止输出后进入停滞超时收尾')
      ok(ctrl.get(id)?.status === 'running' && !rpc.closed, '收尾期间保留子进程交出已有结论')
      ok(/停滞超时/.test(ctrl.get(id)?.progressWarning ?? ''), '收尾说明实际停滞原因')
      rpc.emit('event', { type: 'tool_execution_update', toolName: 'read' })
      ok(ctrl.get(id)?.wrapUp?.reason === 'timeout', '迟到工具更新不撤销超时收尾')
      ok(await waitFor(() => rpc.closed), '迟到进展不延长收尾宽限，仍会停止进程')
      ok(ctrl.get(id)?.endReason === 'timeout' && /停滞超时/.test(ctrl.get(id)?.error ?? ''), '停止后保留停滞原因与timeout身份')
    } finally {
      delete process.env.YAN_SUBAGENT_IDLE_MS
      delete process.env.YAN_SUBAGENT_GRACE_MS
    }
    await ctrl.stopAll()
  }

  {
    const factory = makeRpcFactory()
    process.env.YAN_SUBAGENT_IDLE_MS = '1000'
    process.env.YAN_SUBAGENT_TIMEOUT_MS = '250'
    process.env.YAN_SUBAGENT_GRACE_MS = '70'
    const ctrl = new SubagentController({ cwd: 'C:/proj-a', createRpc: factory.createRpc, onChange: () => {}, prepare: fakePrepare })
    try {
      const res = await ctrl.start('工具静默，总时长只提醒', undefined, 'controlled-cwd', { timeoutMinutes: 15 })
      const id = res.run.id
      ok(await waitFor(() => /已告知主会话/.test(ctrl.get(id)?.progressWarning ?? '')), '总时长先到：只标记并通知')
      ok(ctrl.get(id)?.status === 'running', '总时长到了仍在运行')
      ok(await waitFor(() => ctrl.get(id)?.status === 'error', 5000), '之后真的停滞仍按停滞超时收尾')
      ok(/停滞超时/.test(ctrl.get(id)?.error ?? '') && factory.created[0].closed, '终止原因是停滞，且清理子进程', ctrl.get(id)?.error)
    } finally {
      delete process.env.YAN_SUBAGENT_IDLE_MS
      delete process.env.YAN_SUBAGENT_TIMEOUT_MS
      delete process.env.YAN_SUBAGENT_GRACE_MS
      await ctrl.stopAll()
    }
  }

  {
    const factory = makeRpcFactory()
    const ctrl = new SubagentController({ cwd: 'C:/events', createRpc: factory.createRpc, onChange: () => {}, prepare: fakePrepare })
    const started = await ctrl.start('事件边界', undefined, 'controlled-cwd')
    const run = ctrl.runs.get(started.run.id)
    try {
      ok(run.idleMs === 10 * 60_000 && run.graceMs === 75_000, '默认停滞10分钟、收尾75秒')
      run.lastProgressAt = Date.now() - run.idleMs - 1
      const stale = run.lastProgressAt
      factory.created[0].emit('event', { type: 'response', success: true })
      ok(run.lastProgressAt === stale, '状态响应不能冒充模型或工具进展')
      factory.created[0].emit('event', { type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: '' } })
      ctrl.onWatch(run)
      ok(!run.wrapUp && run.lastProgressAt > stale, '模型流式输出重置停滞时钟')
      for (const type of ['compaction_start', 'compaction_end']) {
        run.lastProgressAt = stale
        run.awaitingBackground = true
        factory.created[0].emit('event', { type, reason: 'threshold' })
        ok(run.lastProgressAt > stale && !run.awaitingBackground, type + ' 重置停滞时钟及后台等待标记')
      }
      run.lastProgressAt = Date.now() - run.idleMs - 1
      ctrl.onWatch(run)
      ok(run.wrapUp?.reason === 'timeout' && /10 分钟/.test(run.progressWarning), '默认10分钟停滞触发实际超时收尾')
    } finally { await ctrl.stopAll() }
  }

  {
    const factory = makeRpcFactory()
    const ctrl = new SubagentController({ cwd: 'C:/events', createRpc: factory.createRpc, onChange: () => {}, prepare: fakePrepare })
    const started = await ctrl.start('长命令', undefined, 'controlled-cwd')
    const run = ctrl.runs.get(started.run.id)
    try {
      const rpc = factory.created[0]
      rpc.emit('event', { type: 'tool_execution_start', toolName: 'bash', toolCallId: 't1' })
      run.lastProgressAt = Date.now() - run.idleMs - 1
      ctrl.onWatch(run)
      ok(!run.wrapUp, '工具仍在执行时，超过基础停滞期限不收尾')
      run.lastProgressAt = Date.now() - run.idleMs * 6 - 1
      ctrl.onWatch(run)
      ok(run.wrapUp?.reason === 'timeout', '工具执行也有放宽后的兜底期限')
    } finally { await ctrl.stopAll() }
  }

  {
    const factory = makeRpcFactory()
    const steers = []
    const ctrl = new SubagentController({
      cwd: 'C:/proj-a',
      createRpc: (opts) => {
        const rpc = factory.createRpc(opts)
        const inner = rpc.command
        rpc.command = async (type, payload) => {
          if (type === 'steer') steers.push(payload)
          return inner(type, payload)
        }
        return rpc
      },
      onChange: () => {},
      prepare: fakePrepare
    })
    const res = await ctrl.start('连续查很多次', undefined, 'controlled-cwd', { goal: '连续查很多次' })
    const rpc = factory.created[0]
    const id = res.run?.id ?? ''
    for (let i = 0; i < 350; i += 1) rpc.emit('event', { type: 'tool_execution_start', toolName: 'read' })
    ok(steers.length === 0 && !ctrl.get(id)?.wrapUp, '调用次数不设宿主上限，超过旧阈值也不收尾')
    ok(ctrl.get(id)?.toolCalls === 350, '统计所有调用供用户查看')
    rpc.emit('event', { type: 'agent_settled' })
    ok(await waitFor(() => ctrl.get(id)?.status === 'done', 5000) && ctrl.get(id)?.endReason === 'completed', '自主结束标为正常完成', String(ctrl.get(id)?.endReason))
    await ctrl.stopAll()
  }

  {
    const factory = makeRpcFactory()
    const ctrl = new SubagentController({
      cwd: 'C:/proj-a',
      createRpc: factory.createRpc,
      onChange: () => {},
      prepare: fakePrepare
    })
    const res = await ctrl.start('流式 + 工具结果', undefined, 'controlled-cwd')
    const id = res.run?.id
    const rpc = factory.created[0]
    const push = (type, message) => rpc.emit('event', { type, message })

    push('message_start', { role: 'user', content: '去写个文件' })
    push('message_start', { role: 'assistant', content: [] })
    rpc.emit('event', {
      type: 'message_update',
      assistantMessageEvent: { type: 'toolcall_start', contentIndex: 0, id: 'tc1', toolName: 'write' }
    })
    ok(ctrl.get(id)?.transcript.at(-1)?.toolCalls?.[0]?.status === 'running', '工具调用的 toolcall_start 增量在 message_end 前就能读到')
    push('message_end', {
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'tc1', name: 'write', arguments: {} }]
    })
    push('message_end', {
      role: 'toolResult',
      toolCallId: 'tc1',
      toolName: 'write',
      content: [{ type: 'text', text: 'ok' }]
    })
    push('message_start', { role: 'assistant', content: [] })
    push('message_end', { role: 'assistant', content: [{ type: 'text', text: '写好了' }] })

    const t = ctrl.get(id)?.transcript ?? []
    ok(t.length === 3, '流式回合只落三条消息（用户 / 工具调用 / 最终回复）', `条数=${t.length}`)
    ok(t[1]?.toolCalls?.[0]?.id === 'tc1', '工具调用消息就位')
    ok(t[1]?.toolCalls?.[0]?.output === 'ok', '工具结果回填到同一条调用上')
    ok(t[2]?.text === '写好了', '最终回复的文本没有被流式重复盖掉', JSON.stringify(t[2]?.text))
    await ctrl.stopAll()
  }

  {
    const factory = makeRpcFactory()
    const ctrl = new SubagentController({ cwd: 'C:/stream-1.4.0', createRpc: factory.createRpc, onChange: () => {}, prepare: fakePrepare })
    const started = await ctrl.start('真实 1.4.0 message_update 形状', undefined, 'controlled-cwd')
    const id = started.run.id
    const rpc = factory.created[0]
    const emitDelta = (assistantMessageEvent, usage) =>
      rpc.emit('event', { type: 'message_update', ...(usage ? { usage } : {}), assistantMessageEvent })

    rpc.emit('event', { type: 'message_start', message: { role: 'assistant', content: [] } })

    emitDelta({ type: 'thinking_start', contentIndex: 0 })
    emitDelta({ type: 'thinking_delta', contentIndex: 0, delta: '先想' })
    emitDelta({ type: 'thinking_delta', contentIndex: 0, delta: '一下' })
    ok(ctrl.get(id).transcript.at(-1).thinking === '先想一下', 'thinking 增量在 message_end 前就能读到')
    emitDelta({ type: 'thinking_end', contentIndex: 0 })

    emitDelta({ type: 'text_delta', contentIndex: 1, delta: '正在' })
    emitDelta({ type: 'text_delta', contentIndex: 1, delta: '写文件' })
    ok(ctrl.get(id).transcript.at(-1).text === '正在写文件', '正文增量在 message_end 前就能读到')

    emitDelta({ type: 'toolcall_start', contentIndex: 2, id: 'tc1', toolName: 'write' })
    emitDelta({ type: 'toolcall_delta', contentIndex: 2, delta: '{"path":' })
    let call = ctrl.get(id).transcript.at(-1).toolCalls?.find((c) => c.id === 'tc1')
    ok(call?.status === 'running' && call?.args === undefined, '工具参数还没拼完时 args 未就位')
    emitDelta({ type: 'toolcall_delta', contentIndex: 2, delta: '"a.txt"}' })
    call = ctrl.get(id).transcript.at(-1).toolCalls?.find((c) => c.id === 'tc1')
    ok(call?.args?.path === 'a.txt', '工具参数增量拼完后 args 在 message_end 前就解析出来', JSON.stringify(call?.args))
    emitDelta(
      { type: 'toolcall_end', contentIndex: 2, toolCall: { type: 'toolCall', id: 'tc1', name: 'write', arguments: { path: 'a.txt' } } },
      { input: 20, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 30, cost: { total: 0 } }
    )
    ok(ctrl.get(id).usage?.input === 20 && ctrl.get(id).usage?.output === 10, 'message_update 顶层 usage 在 message_end 前就已经计入')

    rpc.emit('event', {
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '先想一下' },
          { type: 'text', text: '正在写文件，完成' },
          { type: 'toolCall', id: 'tc1', name: 'write', arguments: { path: 'a.txt' } }
        ],
        usage: { input: 20, output: 12, cacheRead: 0, cacheWrite: 0, totalTokens: 32, cost: { total: 0 } }
      }
    })
    const final = ctrl.get(id).transcript.at(-1)
    ok(final.text === '正在写文件，完成', 'message_end 用权威全文整条替换掉增量拼出来的内容')
    ok(final.toolCalls?.[0]?.status === 'ok', 'message_end 替换后工具调用状态来自权威消息，不停在 running')
    ok(ctrl.get(id).usage?.output === 12, 'message_end 的 usage 按消息 id 覆盖同一条流式消息的用量，不与增量阶段的用量相加')
    await ctrl.stopAll()
  }

  {
    const factory = makeRpcFactory()
    const ctrl = new SubagentController({ cwd: 'C:/progress-updates', createRpc: factory.createRpc, onChange: () => {}, prepare: fakePrepare })
    const started = await ctrl.start('progress-update 模型流式期间不提升推理为正文', undefined, 'controlled-cwd')
    const id = started.run.id
    const rpc = factory.created[0]
    const emitDelta = (assistantMessageEvent) => rpc.emit('event', { type: 'message_update', assistantMessageEvent })

    rpc.emit('event', { type: 'message_start', message: { role: 'assistant', content: [], model: 'claude-sonnet-5-5' } })
    emitDelta({ type: 'thinking_start', contentIndex: 0 })
    emitDelta({ type: 'thinking_delta', contentIndex: 0, delta: '先想想要不要写文件' })
    emitDelta({ type: 'thinking_end', contentIndex: 0 })
    emitDelta({ type: 'toolcall_start', contentIndex: 1, id: 'tc1', toolName: 'write' })

    const mid = ctrl.get(id).transcript.at(-1)
    ok(mid.thinking === '先想想要不要写文件', 'claude-sonnet-5-5 流式时思考内容仍在 thinking，紧跟的 toolcall_start 没把它提升为正文')
    ok(!mid.text, 'claude-sonnet-5-5 流式时思考内容没有混进正文', JSON.stringify(mid.text))

    rpc.emit('event', {
      type: 'message_end',
      message: {
        role: 'assistant',
        model: 'claude-sonnet-5-5',
        content: [
          { type: 'thinking', thinking: '先想想要不要写文件' },
          { type: 'toolCall', id: 'tc1', name: 'write', arguments: {} }
        ]
      }
    })
    const final = ctrl.get(id).transcript.at(-1)
    ok(final.thinking === '先想想要不要写文件', 'message_end 的最终展示思考内容仍在 thinking')
    ok(mid.thinking === final.thinking && mid.text === final.text, '流式期间与 message_end 的最终展示一致，不会在结束时从正文跳回思考')
    await ctrl.stopAll()
  }

  {
    await withTestDir('yan-subagent-ctrl-', async (root) => {
      const archive = join(root, 'archives')
      await mkdir(archive, { recursive: true })
      const git = (args) => execFileAsync('git', args, { cwd: root, windowsHide: true, encoding: 'utf8' })
      await git(['init', '-q'])
      await git(['config', 'user.email', 'yan-tests@example.invalid'])
      await git(['config', 'user.name', 'Yan tests'])
      await writeFile(join(root, 'base.txt'), 'base\n', 'utf8')
      await git(['add', 'base.txt'])
      await git(['commit', '-qm', 'base'])

      const factory = makeRpcFactory()
      const ctrl = new SubagentController({
        cwd: root,
        archiveDir: archive,
        createRpc: factory.createRpc,
        onChange: () => {}
      })
      const res = await ctrl.start('在隔离区写一个文件', undefined, 'worktree')
      ok(res.ok === true, '写入型子代理拿到独立 worktree', res.error ?? '')
      const run = res.run
      ok(run?.isolation === 'worktree' && run.cwd !== root, 'worktree 与主工作目录不同', run?.cwd)
      ok(!(factory.created[0]?.args ?? []).includes('--tools'), '写入型子代理不套只读白名单')

      await writeFile(join(run.cwd, 'new.txt'), 'created\n', 'utf8')
      factory.created[0].emit('event', { type: 'agent_settled' })
      const closed = await waitFor(() => factory.created[0]?.closed === true)
      ok(closed, '真实 worktree 任务结束后子进程也收掉了（目录才删得掉）')
      const pending = await waitFor(() => ctrl.get(run.id)?.review === 'pending')
      ok(pending, '普通结束先把 worktree 留给用户审阅', ctrl.get(run.id)?.review)
      ok(existsSync(run.cwd), '审阅期间 worktree 还在磁盘上')
      ok(ctrl.get(run.id).resumable?.ok === true, '审阅前的 worktree 子代理标明可续派', JSON.stringify(ctrl.get(run.id).resumable))
      await mkdir(join(archive, 'sessions', run.id), { recursive: true })
      await writeFile(join(archive, 'sessions', run.id, 'a.jsonl'), '{}\n')
      const again = await ctrl.send(run.id, '再改一点', 'steer', { from: 'user' })
      ok(again.ok && again.delivery === 'resumed' && factory.created.at(-1).cwd === run.cwd, '审阅前可在原 worktree 续接', JSON.stringify(again))
      factory.created.at(-1).emit('event', { type: 'agent_settled' })
      ok(await waitFor(() => ctrl.get(run.id)?.review === 'pending' && ctrl.get(run.id)?.status === 'done' && ctrl.get(run.id)?.diff?.files === 1), '续接结束后重新进入待审阅', ctrl.get(run.id)?.review)
      ok(existsSync(run.cwd) && ctrl.get(run.id).diff?.files === 1, '续接后 worktree 与补丁仍在', JSON.stringify(ctrl.get(run.id).diff))

      await ctrl.stopAll()
      const after = ctrl.get(run.id)
      ok(after?.review === 'pending', '退出时保留未审阅的 worktree，仍待处置', after?.review)
      ok(after?.diff?.files === 1 && !!after?.diff?.patchPath && existsSync(after.diff.patchPath), '退出时补丁已存档作备份', JSON.stringify(after?.diff))
      ok(existsSync(run.cwd), '退出后 worktree 仍在，可续接')

      await ctrl.stopAll()
      ok(ctrl.get(run.id)?.review === 'pending' && existsSync(run.cwd), '重复退出不改变状态')
      const history = new SubagentController({ cwd: 'C:/unrelated-current-project', archiveDir: archive, onChange: () => {} })
      await history.loadHistory()
      ok(history.get(run.id)?.review === 'pending' && history.get(run.id)?.diff?.files === 1 && history.get(run.id)?.resumable?.ok === true, '重启后保留待审阅状态且可续接')
      const merged = await history.merge(run.id)
      ok(merged.ok && existsSync(join(root, 'new.txt')) && !existsSync(run.cwd), '历史合并应用到原 rootCwd，合并后才删工作树')
      ok((await history.merge(run.id)).ok, '历史合并审阅状态持久化且重复操作不重复套补丁')

      const liveFactory = makeRpcFactory()
      const live = new SubagentController({ cwd: root, archiveDir: archive, createRpc: liveFactory.createRpc, onChange: () => {} })
      const liveRun = (await live.start('归档后不重启直接合并', undefined, 'worktree')).run
      await writeFile(join(liveRun.cwd, 'live.txt'), 'live\n', 'utf8')
      liveFactory.created[0].emit('event', { type: 'agent_settled' })
      ok(await waitFor(() => live.get(liveRun.id)?.review === 'pending'), '第二个 worktree 进入待审阅')
      await live.stopAll()
      ok(live.get(liveRun.id)?.review === 'pending' && existsSync(liveRun.cwd), '「全部停止」后仍待处置且工作树保留')
      const liveMerged = await live.merge(liveRun.id)
      ok(liveMerged.ok && existsSync(join(root, 'live.txt')) && live.get(liveRun.id)?.review === 'merged' && !existsSync(liveRun.cwd), '不重启也能合并，合并后工作树已删', JSON.stringify(liveMerged))
      {
        const spy = makeRpcFactory(), prompts = []
        let failNext = false
        const wrapped = (opts) => {
          const rpc = spy.createRpc(opts)
          if (failNext) {
            failNext = false
            rpc.spawn = () => { rpc.emit('stderr', 'Stored session working directory does not exist'); rpc.emit('exit', 1, null) }
          }
          const command = rpc.command
          rpc.command = async (type, payload) => { if (type === 'prompt') prompts.push(payload.message); return command(type, payload) }
          return rpc
        }
        const again = new SubagentController({ cwd: root, archiveDir: archive, createRpc: wrapped, onChange: () => {} })
        await again.loadHistory()
        ok(again.get(liveRun.id)?.review === 'merged' && again.get(liveRun.id)?.resumable?.ok === true, '已合并的 worktree 子代理标明可续接', JSON.stringify(again.get(liveRun.id)?.resumable))
        await writeFile(join(root, 'base.txt'), 'base\nlocal edit\n', 'utf8')
        await mkdir(join(archive, 'sessions', liveRun.id), { recursive: true })
        await writeFile(join(archive, 'sessions', liveRun.id, 'a.jsonl'), JSON.stringify({ type: 'session', id: 's-live', cwd: liveRun.cwd }) + '\n')
        const snap = async () => ({
          status: (await git(['status', '--porcelain=v1', '-uall'])).stdout,
          index: await readFile(join(root, '.git', 'index')),
          stash: (await git(['stash', 'list'])).stdout,
          head: (await git(['rev-parse', 'HEAD'])).stdout,
          branches: (await git(['branch', '--list'])).stdout,
          base: await readFile(join(root, 'base.txt'), 'utf8')
        })
        const before = await snap()
        failNext = true
        const failed = await again.send(liveRun.id, '先失败一次', 'steer', { from: 'user' })
        const failedCwd = spy.created.at(-1).cwd
        ok(!failed.ok && failedCwd !== liveRun.cwd, '续接时 pi 提前退出则续接失败', JSON.stringify(failed))
        ok(await waitFor(() => !existsSync(failedCwd) && again.get(liveRun.id)?.review === 'merged' && again.get(liveRun.id)?.resumable?.ok === true), '续接启动失败后删掉新工作树，记录退回已合并且仍可续接', JSON.stringify({ exists: existsSync(failedCwd), review: again.get(liveRun.id)?.review, resumable: again.get(liveRun.id)?.resumable }))
        ok(again.get(liveRun.id)?.isolation === 'worktree' && again.get(liveRun.id)?.cwd === liveRun.cwd, '续接启动失败后工作目录记录不变', again.get(liveRun.id)?.cwd)
        ok(again.get(liveRun.id)?.status === 'done' && !!again.get(liveRun.id)?.error && !again.get(liveRun.id)?.launchFailed, '续接启动失败后结束状态退回原记录，失败原因留在 error 里', JSON.stringify({ status: again.get(liveRun.id)?.status, error: again.get(liveRun.id)?.error }))
        ok(!(await git(['worktree', 'list', '--porcelain'])).stdout.toLowerCase().includes(failedCwd.replace(/\\/g, '/').toLowerCase()), '续接启动失败后 git 不再登记新工作树')
        const sent = await again.send(liveRun.id, '再微调一下', 'steer', { from: 'user' })
        ok(sent.ok && sent.delivery === 'resumed', '已合并的 worktree 子代理可续接', JSON.stringify(sent))
        const after = await snap()
        ok(before.status === after.status && before.index.equals(after.index) && before.stash === after.stash && before.head === after.head && before.branches === after.branches && before.base === after.base, '续接建快照不改主目录的状态、index、stash、分支', JSON.stringify({ before: before.status, after: after.status }))
        const cur = again.get(liveRun.id)
        ok(cur.review === 'pending' && cur.cwd !== liveRun.cwd && existsSync(cur.cwd) && !existsSync(liveRun.cwd), '续接后在新工作树里，review 回到 pending', JSON.stringify({ cwd: cur.cwd, review: cur.review }))
        ok((await readFile(join(cur.cwd, 'base.txt'), 'utf8')).replace(/\r\n/g, '\n') === 'base\nlocal edit\n' && existsSync(join(cur.cwd, 'live.txt')), '新工作树含主目录未提交修改与未跟踪的新文件')
        const resumeArgs = spy.created.at(-1).args
        ok(resumeArgs[resumeArgs.indexOf('--fork') + 1] === join(archive, 'sessions', liveRun.id, 'a.jsonl') && !resumeArgs.includes('--session'), '已合并续接用 --fork 把会话复制到新工作树，不用 --session 打开记着旧目录的会话', JSON.stringify(resumeArgs))
        ok(spy.created.at(-1).cwd === cur.cwd && prompts.at(-1)?.includes(cur.cwd) && /合并后已清理|cleaned up/.test(prompts.at(-1)), '续接提示说明了新的工作目录与原工作树已清理', prompts.at(-1))
        await writeFile(join(cur.cwd, 'followup.txt'), 'more\n', 'utf8')
        spy.created.at(-1).emit('event', { type: 'agent_settled' })
        ok(await waitFor(() => again.get(liveRun.id)?.status === 'done' && again.get(liveRun.id)?.review === 'pending' && again.get(liveRun.id)?.diff?.files === 1), '续接结束后待审阅', JSON.stringify(again.get(liveRun.id)?.diff))
        ok(JSON.stringify(again.get(liveRun.id).diff.paths) === JSON.stringify(['followup.txt']), '续接后的 diff 只含这次新增的改动', JSON.stringify(again.get(liveRun.id).diff.paths))
        const again2 = await again.merge(liveRun.id)
        ok(again2.ok && existsSync(join(root, 'followup.txt')) && await readFile(join(root, 'base.txt'), 'utf8') === 'base\nlocal edit\n' && !existsSync(cur.cwd), '再次合并只应用新增改动，主目录本地修改保留，工作树清理', JSON.stringify(again2))
        await again.stopAll()
        await rm(join(root, 'followup.txt'), { force: true })
        await git(['checkout', '--', 'base.txt'])
      }
      await rm(join(root, 'live.txt'), { force: true })

      const dropFactory = makeRpcFactory()
      const drop = new SubagentController({ cwd: root, archiveDir: archive, createRpc: dropFactory.createRpc, onChange: () => {} })
      const dropRun = (await drop.start('归档后放弃', undefined, 'worktree')).run
      await writeFile(join(dropRun.cwd, 'drop.txt'), 'drop\n', 'utf8')
      dropFactory.created[0].emit('event', { type: 'agent_settled' })
      ok(await waitFor(() => drop.get(dropRun.id)?.review === 'pending'), '第三个 worktree 进入待审阅')
      await drop.stopAll()
      const dropped = await drop.discard(dropRun.id)
      ok(dropped.ok && drop.get(dropRun.id)?.review === 'discarded' && !existsSync(join(root, 'drop.txt')) && !existsSync(dropRun.cwd), '退出后保留的也能放弃，放弃时才删工作树且不动项目', JSON.stringify(dropped))
      const mergedDiscard = await history.discard(run.id)
      ok(mergedDiscard.ok && !!mergedDiscard.warning && existsSync(join(root, 'new.txt')) && history.get(run.id)?.review === 'merged', '已合并的历史记录再放弃：只带提示、状态仍是已合并，不删原项目文件')
    })
  }

  {
    await withTestDir('inkstone-subagent-emit-', async (archive) => {
      const factory = makeRpcFactory()
      let throwing = true
      const ctrl = new SubagentController({
        cwd: archive, archiveDir: archive, prepare: fakePrepare, createRpc: factory.createRpc,
        onChange: () => { if (throwing) throw new Error('推送处理器崩了') }
      })
      const started = await ctrl.start('推送失败不影响运行', undefined, 'controlled-cwd')
      ok(started.ok, '推送回调抛错不打断启动', started.error)
      throwing = false
      const rpc = factory.created[0]
      rpc.command = async (type, payload, options) => {
        if (type === 'abort') {
          ok(options?.timeoutMs === 5_000, 'abort 带 5 秒超时，不会按默认 30 秒挂住退出')
          return { success: true }
        }
        return { success: true }
      }
      const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { total: 0 } }
      rpc.emit('event', { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '第一版结论' }], usage } })
      ok(ctrl.get(started.run.id)?.result?.summary.includes('第一版结论'), '结果摘要来自最后一条助手消息')
      ok(ctrl.get(started.run.id)?.toolCalls === 0, '推送回调抛错后仍继续处理事件')
      rpc.emit('event', { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '第二版结论' }], usage } })
      ok(ctrl.get(started.run.id)?.result?.summary.includes('第二版结论'), '摘要缓存随新消息失效')
      const stopStarted = Date.now()
      ok((await ctrl.stop(started.run.id)).ok && Date.now() - stopStarted < 2_000, 'abort 立即返回时停止很快结束')

      const liveFactory = makeRpcFactory()
      const live = new SubagentController({ cwd: archive, archiveDir: archive, prepare: fakePrepare, createRpc: liveFactory.createRpc, onChange: () => {} })
      const liveRun = await live.start('收尾期间放弃改动', undefined, 'controlled-cwd')
      liveFactory.created[0].emit('event', { type: 'agent_settled', aborted: false })
      const discarded = await live.discard(liveRun.run.id)
      ok(discarded.ok, '收尾期间放弃改动不抛错', discarded.error)
      ok(await waitFor(() => live.get(liveRun.run.id)?.review === 'discarded'), '放弃标记不被收尾覆盖', live.get(liveRun.run.id)?.review)

      const stale = { id: 'sub-1234abcd', task: '旧记录', cwd: archive, rootCwd: archive, startedAt: 1_000, status: 'done',
        isolation: 'shared-cwd', review: 'none', transcript: [], toolCalls: 0, schemaVersion: 1, hidden: false,
        limits: { totalMs: 1_000, stallTimeoutMs: 2_000, graceMs: 3_000 }, patchPath: join(archive, 'old.patch') }
      await writeFile(join(archive, 'sub-1234abcd.json'), JSON.stringify(stale), 'utf8')
      const reloaded = new SubagentController({ cwd: archive, archiveDir: archive, onChange: () => {} })
      await reloaded.loadHistory()
      const loaded = reloaded.get('sub-1234abcd')
      ok(!!loaded && loaded.status === 'done', '历史记录可读回')
      ok(!('limits' in loaded) && !('patchPath' in loaded) && !('schemaVersion' in loaded), '读回的历史不带写入专用字段', Object.keys(loaded).join(','))
    })
  }

  {
    const archive = await mkdtemp(join(tmpdir(), 'inkstone-subagent-drain-'))
    const factory = makeRpcFactory()
    const abortMs = 60
    let live = 0
    let peak = 0
    const createRpc = (opts) => {
      const rpc = factory.createRpc(opts)
      rpc.command = async (type) => {
        if (type !== 'abort') return { success: true }
        live += 1
        peak = Math.max(peak, live)
        await new Promise((resolve) => setTimeout(resolve, abortMs))
        live -= 1
        return { success: true }
      }
      return rpc
    }
    const ctrl = new SubagentController({ cwd: archive, archiveDir: archive, prepare: fakePrepare, createRpc, onChange: () => {} })
    try {
      const ids = []
      for (let i = 0; i < 8; i += 1) {
        const res = await ctrl.start(`并排启动 ${i}`, undefined, 'controlled-cwd')
        ok(res.ok, `第 ${i + 1} 个子代理启动成功`, res.error)
        ids.push(res.run.id)
      }
      const serialMs = ids.length * abortMs
      const startedAt = Date.now()
      await ctrl.stopAll()
      const elapsed = Date.now() - startedAt
      ok(peak >= 2, '停止全部时多路 abort 同时在飞', `峰值 ${peak}`)
      ok(peak <= 4, '同时在飞的 abort 不超过有界并发上限', `峰值 ${peak}`)
      ok(elapsed < serialMs, '停止全部比逐个串行更快', `${elapsed}ms < ${serialMs}ms`)
      ok(ids.every((id) => ctrl.get(id)?.status === 'cancelled'), '有界并发停止后每个都收尾为已停止', ids.map((id) => ctrl.get(id)?.status).join(','))
      ok(factory.created.every((rpc) => rpc.closed), '每个子代理进程都关掉')
    } finally {
      await ctrl.stopAll().catch(() => undefined)
      await rm(archive, { recursive: true, force: true })
    }
  }

  {
    const archive = await mkdtemp(join(tmpdir(), 'inkstone-subagent-drain-fail-'))
    const factory = makeRpcFactory()
    let brokenClose = 0
    const createRpc = (opts) => {
      const rpc = factory.createRpc(opts)
      if (factory.created.length === 2) {
        rpc.close = async () => {
          brokenClose += 1
          throw new Error('关闭失败')
        }
      }
      return rpc
    }
    const ctrl = new SubagentController({ cwd: archive, archiveDir: archive, prepare: fakePrepare, createRpc, onChange: () => {} })
    try {
      const ids = []
      for (let i = 0; i < 4; i += 1) {
        const res = await ctrl.start(`一起收尾 ${i}`, undefined, 'controlled-cwd')
        ids.push(res.run.id)
      }
      let rejected = false
      await ctrl.stopAll().catch(() => { rejected = true })
      ok(rejected, '某个子代理关不掉时停止全部会报错', String(brokenClose))
      ok(ids.every((id) => ctrl.get(id)?.status === 'cancelled'), '一个失败不影响其余全部收尾', ids.map((id) => ctrl.get(id)?.status).join(','))
      ok(factory.created.filter((rpc) => rpc.closed).length === 3, '其余子代理进程都已关闭', String(factory.created.filter((rpc) => rpc.closed).length))
    } finally {
      await ctrl.stopAll().catch(() => undefined)
      await rm(archive, { recursive: true, force: true })
    }
  }

  {
    const archive = await mkdtemp(join(tmpdir(), 'inkstone-subagent-clear-race-'))
    const factory = makeRpcFactory()
    const removed = []
    const ctrl = new SubagentController({ cwd: archive, archiveDir: archive, prepare: fakePrepare,
      createRpc: factory.createRpc, onChange: () => {}, onRemove: (id) => removed.push(id) })
    try {
      const started = await ctrl.start('清理写盘窗口内续接', undefined, 'controlled-cwd')
      const id = started.run.id
      factory.created[0].emit('event', { type: 'agent_settled', aborted: false })
      ok(await waitFor(() => ctrl.runs.get(id)?.reviewDecided === true), '基线运行结束并完成结算')
      await mkdir(join(archive, 'sessions', id), { recursive: true })
      await writeFile(join(archive, 'sessions', id, 'a.jsonl'), '{}\n')

      const save = ctrl.history.save.bind(ctrl.history)
      let releaseHide = () => {}
      const hideGate = new Promise((resolve) => { releaseHide = resolve })
      let hideStarted = false
      ctrl.history.save = async (...args) => {
        if (!hideStarted) {
          hideStarted = true
          await hideGate
        }
        return save(...args)
      }
      const clearing = ctrl.clearFinished()
      ok(await waitFor(() => hideStarted), '清理已进入历史隐藏的写盘等待')
      const resumed = await ctrl.send(id, '窗口内续接', 'steer', { from: 'user' })
      ok(resumed.ok === true && resumed.delivery === 'resumed', '隐藏写盘期间可以续接', JSON.stringify(resumed))
      const liveAfterResume = ctrl.runs.get(id)
      ok(!!liveAfterResume && liveAfterResume.status === 'running', '续接后是运行中的活运行')
      releaseHide()
      await clearing
      ok(ctrl.runs.get(id) === liveAfterResume, '清理返回后不删除窗口内续接的运行')
      ok(ctrl.get(id)?.status === 'running', '续接的运行没被隐藏写盘连带清掉')
      ok(removed.length === 0, '不触发 onRemove')
      await ctrl.stopAll()
      ok(ctrl.get(id)?.status === 'cancelled', '续接后的运行仍被停止全部收口（不是孤儿）')
    } finally {
      await ctrl.stopAll().catch(() => undefined)
      await rm(archive, { recursive: true, force: true })
    }
  }

  {
    const factory = makeRpcFactory()
    const ctrl = new SubagentController({ cwd: 'C:/ctx-a', createRpc: factory.createRpc, onChange: () => {}, prepare: fakePrepare })
    const dispatchA = { cwd: 'C:/ctx-a', parentSessionId: 'sess-a', parentRunId: 'r-a', parentGeneration: 1, parentMessageId: 'm-a', projectId: 'proj-a' }
    let releaseModel = () => {}
    const modelGate = new Promise((resolve) => { releaseModel = resolve })
    try {
      ctrl.setContext(dispatchA)
      const pendingA = (async () => {
        await modelGate
        return ctrl.start('A 的派发', undefined, 'shared-cwd', undefined, undefined, dispatchA)
      })()
      ctrl.setContext({ cwd: 'C:/ctx-b', parentSessionId: 'sess-b', parentRunId: 'r-b', parentGeneration: 2, projectId: 'proj-b' })
      releaseModel()
      const a = await pendingA
      ok(a.ok === true, 'A 派发成功', a.error ?? '')
      ok(a.run?.cwd === 'C:/ctx-a' && factory.created[0]?.cwd === 'C:/ctx-a', 'await 之后的派发仍用调用时的 cwd', a.run?.cwd)
      ok(a.run?.parentSessionId === 'sess-a' && a.run?.parentRunId === 'r-a' && a.run?.parentGeneration === 1, '归属到调用时的父会话与父实例')
      ok(a.run?.parentMessageId === 'm-a' && a.run?.projectId === 'proj-a', '消息与项目归属也来自调用时的快照')
      const b = await ctrl.start('B 的派发', undefined, 'shared-cwd')
      ok(b.run?.cwd === 'C:/ctx-b' && b.run?.parentSessionId === 'sess-b' && b.run?.projectId === 'proj-b', '不带快照的派发仍用当前上下文')
      await ctrl.stopAll()
    } finally {
      releaseModel()
      await ctrl.stopAll().catch(() => undefined)
    }
  }

  {
    const archive = await mkdtemp(join(tmpdir(), 'inkstone-subagent-patch-throw-'))
    const factory = makeRpcFactory()
    const patches = []
    let throwNext = true
    const ctrl = new SubagentController({ cwd: 'C:/patch-throw', archiveDir: archive, prepare: fakePrepare,
      createRpc: factory.createRpc, onChange: () => {}, onPatch: (payload) => {
        patches.push(payload)
        if (throwNext) {
          throwNext = false
          throw new Error('窗口已销毁')
        }
      } })
    try {
      const started = await ctrl.start('增量推送回调抛错', undefined, 'controlled-cwd')
      const rpc = factory.created[0]
      const id = started.run.id
      rpc.emit('event', { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '第一段' }] } })
      rpc.emit('event', { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '第二段' }] } })
      ok(ctrl.get(id).transcript.length === 2, '基线两条消息')
      rpc.emit('event', { type: 'message_update', message: { role: 'assistant', content: [{ type: 'text', text: '第三段' }] } })
      ok(await waitFor(() => patches.length === 1), '增量推送被调用（回调抛错未终止进程）')
      const base = patches[0].transcriptFrom
      ok(base === 1, '首帧从第二条消息开始', String(base))
      rpc.emit('event', { type: 'message_update', message: { role: 'assistant', content: [{ type: 'text', text: '第三段继续' }] } })
      ok(await waitFor(() => patches.length === 2), '抛错后仍能继续推送增量')
      ok(patches[1].transcriptFrom === base, '抛错的那帧没有推进推送基线', `${patches[1].transcriptFrom} vs ${base}`)
      ok(patches[1].run.transcript.length === 2 && patches[1].run.transcript.at(-1).text === '第三段继续', '下一帧补齐同一段完整正文')
      await ctrl.stopAll()
    } finally {
      await ctrl.stopAll().catch(() => undefined)
      await rm(archive, { recursive: true, force: true })
    }
  }

  {
    const repoRoot = new URL('..', import.meta.url)
    const outDir = fileURLToPath(new URL('.tmp/w4-preview-allow/', repoRoot))
    const { build } = await import('../node_modules/esbuild/lib/main.js')
    await mkdir(outDir, { recursive: true })
    await build({
      entryPoints: [fileURLToPath(new URL('src/main/subagents.ts', repoRoot)), fileURLToPath(new URL('src/main/capability-server.ts', repoRoot)), fileURLToPath(new URL('src/main/artifact-preview-command.ts', repoRoot))],
      outdir: outDir,
      bundle: true,
      format: 'esm',
      platform: 'node',
      logLevel: 'silent',
      outExtension: { '.js': '.mjs' }
    })
    const mod = await import(pathToFileURL(join(outDir, 'subagents.mjs')).href)
    const { CapabilityServer, CAPABILITY_API_VERSION } = await import(pathToFileURL(join(outDir, 'capability-server.mjs')).href)
    const { subagentHostCommands } = mod
    ok(typeof subagentHostCommands === 'function', '子代理宿主命令工厂可用')

    const plain = subagentHostCommands({})
    ok(plain.onlyCommands.join(',') === 'danger.confirm,danger.prefs,danger.review', '没有 previewHtml 时只给审批、权限档查询与审阅留痕', plain.onlyCommands.join(','))

    const readOnlyHost = async () => ({ summary: { kind: 'search' } })
    const readOnly = subagentHostCommands({ readOnlyHost })
    ok(readOnly.onlyCommands.includes('search.query') && readOnly.onlyCommands.includes('search.fetch'), '只读子代理保留查询命令', readOnly.onlyCommands.join(','))
    ok(!readOnly.onlyCommands.includes('artifact.preview'), '只读子代理没有 previewHtml 时不开产物预览', readOnly.onlyCommands.join(','))

    const subagentCwd = join(tmpdir(), 'inkstone-subagent-worktree')
    const previewCalls = []
    const previewHtml = async (htmlPath, root) => {
      previewCalls.push({ htmlPath, root })
      return { shots: [{ scheme: 'light', viewport: 'desktop', path: '/shots/light-desktop.png', horizontalOverflow: false }], consoleErrors: ['boom'] }
    }
    const withPreview = subagentHostCommands({ previewHtml })
    ok(withPreview.onlyCommands.includes('artifact.preview'), '有 previewHtml 时白名单含 artifact.preview', withPreview.onlyCommands.join(','))
    ok(!withPreview.onlyCommands.includes('artifact.attach'), 'artifact.attach 仍不给子代理', withPreview.onlyCommands.join(','))
    const both = subagentHostCommands({ previewHtml, readOnlyHost })
    ok(both.onlyCommands.includes('artifact.preview') && both.onlyCommands.includes('search.query'), '只读子代理有 previewHtml 时也含 artifact.preview', both.onlyCommands.join(','))
    ok(!both.onlyCommands.includes('artifact.exportVideo') && !both.onlyCommands.includes('artifact.exportImage'), '未传导出器时不开导出命令', both.onlyCommands.join(','))

    const videoExportCalls = []
    const imageExportCalls = []
    const withExports = subagentHostCommands({
      previewHtml,
      exportVideo: async (htmlPath, root, req) => {
        videoExportCalls.push({ htmlPath, root, req })
        return { path: join(root, 'demo.mp4'), frames: 30, fps: 30, width: 640, height: 360, duration: 1, bytes: 100, elapsedMs: 10 }
      },
      exportImage: async (htmlPath, root, req) => {
        imageExportCalls.push({ htmlPath, root, req })
        return { path: join(root, 'demo.png'), width: 640, height: 360, scale: 1, pixelWidth: 640, pixelHeight: 360, target: 'page', bytes: 50 }
      }
    })
    ok(withExports.onlyCommands.includes('artifact.exportVideo') && withExports.onlyCommands.includes('artifact.exportImage'), '传导出器时白名单开放视频和图片导出', withExports.onlyCommands.join(','))
    const exportedVideo = await withExports.handle('artifact.exportVideo', { path: 'artifacts/v.html', fps: 24 }, subagentCwd)
    ok(videoExportCalls.length === 1 && videoExportCalls[0].root === subagentCwd && videoExportCalls[0].req.fps === 24 && exportedVideo?.summary?.frames === 30, '子代理可调用 artifact.exportVideo')
    const exportedImage = await withExports.handle('artifact.exportImage', { path: 'artifacts/p.html' }, subagentCwd)
    ok(imageExportCalls.length === 1 && imageExportCalls[0].root === subagentCwd && exportedImage?.summary?.target === 'page', '子代理可调用 artifact.exportImage')

    const summary = await withPreview.handle('artifact.preview', { path: 'artifacts/page.html' }, subagentCwd)
    ok(previewCalls.length === 1, 'artifact.preview 交给 previewHtml 渲染')
    ok(previewCalls[0]?.root === subagentCwd, 'previewHtml 拿到的 root 是子 Agent 自己的工作目录', `${previewCalls[0]?.root} vs ${subagentCwd}`)
    ok(previewCalls[0]?.htmlPath === resolvePath(subagentCwd, 'artifacts/page.html'), '相对路径按子 Agent 工作目录解析', String(previewCalls[0]?.htmlPath))
    ok(summary?.summary?.consoleErrors === 1 && Array.isArray(summary?.summary?.shots), '预览结果整理成 summary', JSON.stringify(summary?.summary))
    ok((await withPreview.handle('danger.confirm', {}, subagentCwd)) === undefined, '非宿主命令留给宿主审批分支')
    const noPreview = await plain.handle('artifact.preview', { path: 'a.html' }, subagentCwd).catch((error) => error)
    ok(noPreview?.code === 'artifact_preview_unavailable', '没有 previewHtml 时拒绝预览', String(noPreview?.code))

    const { runArtifactPreview } = await import(pathToFileURL(join(outDir, 'artifact-preview-command.mjs')).href)
    const previewError = async (rawPath, preview) => runArtifactPreview(preview, rawPath, subagentCwd).catch((error) => error)
    ok((await previewError('', previewHtml))?.code === 'artifact_path_missing', '预览：缺 path 报 artifact_path_missing')
    ok((await previewError('page.txt', previewHtml))?.code === 'artifact_preview_type', '预览：非 HTML 报 artifact_preview_type')
    ok((await previewError('page.html', undefined))?.code === 'artifact_preview_unavailable', '预览：没渲染器报 artifact_preview_unavailable')
    const failing = (message) => async () => { throw new Error(message) }
    ok((await previewError('page.html', failing('preview_outside')))?.code === 'artifact_path_outside', '预览：越界报 artifact_path_outside')
    ok((await previewError('page.html', failing('preview_size')))?.code === 'artifact_too_large', '预览：尺寸报 artifact_too_large')
    ok((await previewError('page.html', failing('preview_busy')))?.code === 'artifact_preview_busy', '预览：并发上限报 artifact_preview_busy')
    ok((await previewError('page.html', failing('socket hang up')))?.code === 'artifact_preview_failed', '预览：其他失败报 artifact_preview_failed')
    const absoluteShot = []
    const absolutePath = join(subagentCwd, 'artifacts/abs.html')
    await runArtifactPreview(async (htmlPath, root) => { absoluteShot.push({ htmlPath, root }); return { shots: [], consoleErrors: [] } }, absolutePath, subagentCwd)
    ok(absoluteShot[0]?.htmlPath === absolutePath, '预览：绝对路径原样交给渲染器', String(absoluteShot[0]?.htmlPath))

    const opsDir = await mkdtemp(join(tmpdir(), 'inkstone-subagent-preview-ops-'))
    const server = new CapabilityServer({
      opsDir,
      onlyCommands: withPreview.onlyCommands,
      handlers: {
        run: async (command, params) => (await withPreview.handle(command, params, subagentCwd)) ?? { summary: { kind: 'danger-confirm' } }
      }
    })
    const endpoint = await server.start({ sessionId: 'sub-preview', projectId: 'proj-preview' })
    const call = async (command, params = {}) => {
      const res = await fetch(endpoint.url + '/rpc', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + endpoint.token, 'content-type': 'application/json' },
        body: JSON.stringify({ apiVersion: CAPABILITY_API_VERSION, sessionId: 'sub-preview', projectId: 'proj-preview', command, params })
      })
      return { status: res.status, body: await res.json() }
    }
    try {
      const preview = await call('artifact.preview', { path: 'artifacts/page.html' })
      ok(preview.status === 200 && preview.body.ok === true, '子代理经宿主能力服务能跑 artifact.preview', JSON.stringify(preview.body).slice(0, 200))
      const attach = await call('artifact.attach', { path: 'artifacts/page.html' })
      ok(attach.status === 400 && attach.body?.error === 'unknown_command', 'artifact.attach 在子代理侧仍被拒', JSON.stringify(attach.body))

      const locked = new CapabilityServer({ opsDir: join(opsDir, 'locked'), onlyCommands: plain.onlyCommands, handlers: { run: async () => ({ summary: {} }) } })
      const lockedEndpoint = await locked.start({ sessionId: 'sub-plain', projectId: 'proj-preview' })
      try {
        const res = await fetch(lockedEndpoint.url + '/rpc', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + lockedEndpoint.token, 'content-type': 'application/json' },
          body: JSON.stringify({ apiVersion: CAPABILITY_API_VERSION, sessionId: 'sub-plain', projectId: 'proj-preview', command: 'artifact.preview', params: { path: 'a.html' } })
        })
        const body = await res.json()
        ok(res.status === 400 && body?.error === 'unknown_command', '没有 previewHtml 的子代理服务端也拒 artifact.preview', JSON.stringify(body))
      } finally {
        locked.stop()
      }
    } finally {
      server.stop()
      await rm(opsDir, { recursive: true, force: true })
    }
  }
}

await runSuite(import.meta.url, async (ok, compile) => {
  const { SubagentController } = await compile('src/main/subagents.ts')
  await runSubagentControllerTests(ok, SubagentController)
})
