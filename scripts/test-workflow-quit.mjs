import './lib/test-isolate.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promptRpcFactory } from './lib/subagent-test-fixtures.mjs'
import { buildTest, runSuite, sleep, waitFor } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile, { tempDir }) => {
  const { WorkflowService } = await compile('src/main/workflows/service.ts')
  const { SubagentController } = await compile('src/main/subagents.ts')
  const dir = await tempDir('inkstone-workflow-quit-')
  const workerPath = join(dir, 'workflow-worker.mjs')
  await buildTest('src/main/workflows/worker.ts', workerPath)
  const project = join(dir, 'project')
  await mkdir(project)
  const notices = []
  const modelCalls = []
  const target = { getState: () => ({}), holdsNotices: () => false, send: async (text) => (notices.push(text), { ok: true }) }

  // 和 index.ts 一样把两边接起来：子代理结束时通知工作流
  const boot = async (findTarget) => {
    const factory = promptRpcFactory('test', 'model')
    let service
    const ctrl = new SubagentController({
      cwd: project, archiveDir: join(dir, 'subagents'), createRpc: factory.createRpc,
      onChange: () => service.onSubagentChange(),
      onFinished: (run) => { if (service.owns(run)) service.onSubagentFinished(run) }
    })
    ctrl.waitTranscriptQuiet = async () => {}
    await ctrl.loadHistory()
    service = new WorkflowService({
      root: join(dir, 'runs'), workerPath,
      subagentCommand: async (command, params, context) => {
        if (command === 'subagent.start') {
          const started = await ctrl.start(params.task, undefined, 'shared-cwd', undefined, undefined, context)
          if (!started.ok) throw new Error(started.error)
          return { data: started.run, summary: { id: started.run.id } }
        }
        await ctrl.stop(params.id)
        return { summary: { id: params.id } }
      },
      getSubagent: (id) => ctrl.getFull(id),
      runningSubagents: () => ctrl.runningCount,
      modelHost: { call: async (req) => (modelCalls.push(req.prompt), { text: req.prompt, model: req.model, stopReason: 'stop', durationMs: 1 }) },
      findTarget, push: () => {}, waitPollMs: 50, slotPollMs: 20, noticePollMs: 10, pushDelayMs: 5
    })
    return { ctrl, service, factory }
  }

  const context = { cwd: project, model: 'test/model', parentSessionId: 's1', parentRunId: 'run-1', parentGeneration: 1 }
  const script = join(dir, 'audit.js')
  await writeFile(script, `export const meta = { name: '审计', description: '两个子代理查，再汇总' }
const found = await parallel([agent('查甲'), agent('查乙')])
const summary = await model('汇总 ' + JSON.stringify(found))
return { found, summary }`)

  const first = await boot(() => null)
  const id = (await first.service.run('workflow.run', { file: script }, context)).summary.id
  ok(await waitFor(() => first.factory.created.length === 2 && first.factory.created.every((rpc) => rpc.prompts.length === 1)), '两个子代理都在跑')
  const done = first.factory.created[0]
  done.emit('event', { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '甲没问题' }] } })
  done.emit('event', { type: 'agent_settled' })
  ok(await waitFor(async () => (await first.service.list())[0].agents.some((agent) => agent.status === 'done')), '第一个子代理已经查完')

  // 用户退出砚
  await Promise.all([first.service.interruptAll?.(), first.ctrl.stopAll()])
  await sleep(500)
  ok(modelCalls.length === 0, '退出途中不再拿半截结果去调模型', JSON.stringify(modelCalls))

  const second = await boot((run) => (run.sessionId === 's1' ? target : null))
  const [view] = await second.service.list()
  await sleep(100)
  ok(view.status === 'interrupted', '重开后是「已中断」，不是「已完成」', JSON.stringify({ status: view.status, hasResult: view.hasResult }))
  ok(notices.length === 0, '不把没做完的工作流当成完成通知主会话', notices[0]?.slice(0, 200))

  const resumed = await second.service.run('workflow.resume', { id }, { ...context, parentGeneration: 2 })
  ok(resumed.summary.savedResults === 1, '续跑时只重做没做完的那个', JSON.stringify(resumed.summary))
  ok(await waitFor(() => second.factory.created[0]?.prompts.length === 1) && /查乙/.test(second.factory.created[0].prompts[0]), '重新派的是没查完的乙')
  await second.service.control(id, 'stop')
})
