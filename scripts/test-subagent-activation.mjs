import { deferred, runSuite } from './lib/test-suite.mjs'
import { recordingRpcFactory } from './lib/subagent-test-fixtures.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, compile, { tempDir }) => {
  const { SubagentController } = await compile('src/main/subagents.ts')
  const startup = []
  for (const mode of ['failure', 'throw', 'success']) {
    const root = await tempDir('inkstone-sub-launch-')
    const factory = recordingRpcFactory(), gate = deferred(), entered = deferred()
    const ctrl = new SubagentController({ cwd: root, archiveDir: root, parentSessionId: 'parent',
      prepare: async (rootCwd, id, isolation) => ({ isolation, rootCwd, cwd: rootCwd }),
      createRpc(opts) {
        const rpc = factory.createRpc(opts), command = rpc.command
        if (factory.created.length === 1) rpc.command = async (type, ...args) => {
          if (type !== 'prompt') return command(type, ...args)
          entered.release()
          await gate.promise
          if (mode === 'throw') throw new Error('old process closed')
          return { success: mode === 'success' }
        }
        return rpc
      }, onChange() {}, onFinished() {} })
    try {
      const launch = ctrl.start('old', undefined, 'controlled-cwd')
      await entered.promise
      const [id] = ctrl.runs.keys()
      const session = join(root, 'sessions', id)
      await mkdir(session, { recursive: true })
      await writeFile(join(session, 'a.jsonl'), '{}\\n')
      await ctrl.stop(id)
      const next = await ctrl.send(id, 'new', 'steer', { from: 'user' })
      assert.ok(next.ok, next.error)
      gate.release()
      startup.push([(await launch).ok, ctrl.get(id).status])
    } finally {
      gate.release()
      await ctrl.stopAll()
    }
  }
  assert.deepEqual(startup, Array.from({ length: 3 }, () => [false, 'running']), '首轮迟到的成功或失败回执都不得落到续派任务')
  const results = []
  const modes = ['send', 'queued', 'resume', 'drain', 'wrap']
  for (const mode of modes) {
    const root = await tempDir('inkstone-sub-activation-')
    const factory = recordingRpcFactory()
    const ctrl = new SubagentController({ cwd: root, archiveDir: root, parentSessionId: 'parent',
      prepare: async (rootCwd, id, isolation) => ({ isolation, rootCwd, cwd: rootCwd }),
      createRpc: factory.createRpc, onChange() {}, onFinished() {} })
    const gate = deferred(), entered = deferred()
    try {
      const started = await ctrl.start('original', undefined, 'controlled-cwd')
      assert.ok(started.ok, started.error)
      const id = started.run.id, run = ctrl.runs.get(id)
      const session = join(root, 'sessions', id)
      await mkdir(session, { recursive: true })
      await writeFile(join(session, 'a.jsonl'), '{}\n')
      let old
      if (mode === 'send' || mode === 'queued') {
        if (mode === 'queued') run.quotaRecovery = {}
        const write = ctrl.writeMetadata.bind(ctrl)
        ctrl.writeMetadata = async (...args) => {
          ctrl.writeMetadata = write
          await write(...args)
          entered.release()
          await gate.promise
        }
        old = ctrl.send(id, 'late', 'steer', { from: 'user' })
      } else {
        const rpc = run.rpc, command = rpc.command
        if (mode === 'drain') run.queued = [{ text: 'early', mode: 'steer', from: 'user' }]
        rpc.command = async (type, payload, opts) => {
          if (type !== (mode === 'wrap' ? 'steer' : 'prompt') || (mode === 'drain' && !payload.streamingBehavior)) return command(type, payload, opts)
          entered.release()
          await gate.promise
          return { success: false, error: 'old quota prompt failed' }
        }
        old = mode === 'wrap' ? ctrl.wrapUp(run, 'timeout') : ctrl.resumeAfterQuota(run)
      }
      await entered.promise
      await ctrl.stop(id)
      const next = await ctrl.send(id, 'new', 'steer', { from: 'user' })
      assert.ok(next.ok, next.error)
      gate.release()
      const response = await old
      const prompts = factory.created[1].commands.filter(c => c.type === 'prompt')
      results.push([mode, ctrl.get(id).status, prompts.length, !!response?.ok, !!run.queued?.length])
    } finally {
      gate.release()
      await ctrl.stopAll()
    }
  }
  assert.deepEqual(results, modes.map(mode => [mode, 'running', 1, false, false]))
  ok(true, '续派后旧消息不进入新进程，旧额度恢复失败不终止新任务')
})
