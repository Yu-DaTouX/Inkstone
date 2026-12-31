import './lib/test-isolate.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

const usage = (cost) => ({ input: 100, output: 20, cacheRead: 1000, cacheWrite: 0, totalTokens: 1120, cost, reportedMessages: 1 })
const record = (id, parentSessionId, cost, extra = {}) => ({ id, task: id, status: 'done', review: 'none', isolation: 'shared-cwd', startedAt: 1, endedAt: 2, cwd: '.', rootCwd: '.', transcript: [], toolCalls: 0, parentSessionId, usage: usage(cost), ...extra })

await runSuite(import.meta.url, async (ok, compile) => {
  const { SubagentController } = await compile('src/main/subagents.ts')
  const { SubagentHistory } = await compile('src/main/subagent-history.ts')
  const { viewSubagentMetrics } = await compile('src/renderer/src/state/subagent-view.ts')
  const { clearedUsageOf, mergeClearedUsage } = await compile('src/shared/subagent-usage.ts')

  const total = (runs, cleared, sessionId = 'a') => viewSubagentMetrics({
    peekedSessionId: null, peekedPath: null, session: { sessionId }, runners: [], subagents: runs, clearedSubagentUsage: cleared
  })

  await withTestDir('inkstone-cleared-usage-', async (dir) => {
    for (const item of [record('sub-1', 'a', 1.5), record('sub-2', 'a', 2.5), record('sub-3', 'b', 10)]) {
      await writeFile(join(dir, `${item.id}.json`), JSON.stringify(item))
    }
    const open = async () => {
      const ctrl = new SubagentController({ cwd: dir, archiveDir: dir, onChange: () => {}, pruneHistory: () => false })
      await ctrl.loadHistory()
      return ctrl
    }
    const ctrl = await open()
    const before = total(ctrl.list(), ctrl.clearedUsage())
    ok(before.cost === 4 && before.tokens === 2240 && before.total === 2, '清除前按归属会话合计', JSON.stringify(before))

    const { registerSubagentsIpc } = await compile('src/main/ipc/subagents-ipc.ts', { electron: true })
    const channels = new Map()
    registerSubagentsIpc({ handle: (key, handler) => channels.set(key, handler) }, { service: { get: async () => ctrl } })
    const clear = channels.get('yan:subagents:clear')
    await clear({ ids: ['sub-1'] }).catch(() => {})
    const visible = (await open()).list().map(run => run.id).sort()
    ok(visible.join() === 'sub-1,sub-2,sub-3', '错误形状的参数不能隐藏全部记录', JSON.stringify(visible))

    await ctrl.clearFinished(['sub-1'])
    const after = total(ctrl.list(), ctrl.clearedUsage())
    ok(after.total === 1 && after.cost === 4 && after.tokens === 2240, '清除后列表变短，费用和用量不变', JSON.stringify(after))
    ok(total(ctrl.list(), ctrl.clearedUsage(), 'b').cost === 10, '清除的花费不算到其他会话')

    const reopened = await open()
    const cold = total(reopened.list(), reopened.clearedUsage())
    ok(cold.total === 1 && cold.cost === 4 && cold.tokens === 2240, '重启后仍计入已清除的花费', JSON.stringify(cold))

    const history = new SubagentHistory(dir)
    await history.load()
    await history.forget(['sub-1', 'sub-2'])
    const ledger = JSON.parse(await readFile(join(dir, 'cleared-usage.json'), 'utf8'))
    ok(ledger.usage.length === 1 && ledger.usage[0].cost === 4, '自动清理把已清除与未清除的记录按会话并成一条', JSON.stringify(ledger))
    ok(total(history.list().map((item) => item.run), history.clearedUsage()).cost === 4, '自动清理后合计不变')
    await history.forget(['sub-1', 'sub-none'])
    ok(history.clearedUsage()[0].cost === 4, '重复清理同一条不重复计费')
  })

  await withTestDir('inkstone-cleared-prune-', async (dir) => {
    for (const item of [record('sub-8', 'a', 1), record('sub-9', 'a', 2)]) await writeFile(join(dir, `${item.id}.json`), JSON.stringify(item))
    process.env.YAN_SUBAGENT_KEEP_COUNT = '1'
    process.env.YAN_SUBAGENT_KEEP_DAYS = '0.000001'
    try {
      const ctrl = new SubagentController({ cwd: dir, archiveDir: dir, onChange: () => {} })
      await new Promise((resolve) => setTimeout(resolve, 200))
      await ctrl.loadHistory()
      for (let i = 0; i < 100 && !existsSync(join(dir, 'cleared-usage.json')); i++) await new Promise((resolve) => setTimeout(resolve, 50))
      ok(['sub-8', 'sub-9'].filter((id) => existsSync(join(dir, `${id}.json`))).length === 1 && ctrl.list().length === 1, '启动时自动清理掉一条旧记录')
      ok(total(ctrl.list(), ctrl.clearedUsage()).cost === 3, '启动时的自动清理不减少会话费用', JSON.stringify([ctrl.list().length, ctrl.clearedUsage()]))
    } finally {
      delete process.env.YAN_SUBAGENT_KEEP_COUNT
      delete process.env.YAN_SUBAGENT_KEEP_DAYS
    }
  })

  await withTestDir('inkstone-clear-selection-', async (dir) => {
    for (const run of [record('sub-11', 'a', 1), record('sub-12', 'a', 2)]) {
      await writeFile(join(dir, run.id + '.json'), JSON.stringify(run))
    }
    const ctrl = new SubagentController({ cwd: dir, archiveDir: dir, onChange() {}, pruneHistory: () => false })
    await ctrl.loadHistory()
    const { registerSubagentsIpc } = await compile('src/main/ipc/subagents-ipc.ts', { electron: true })
    const channels = new Map()
    registerSubagentsIpc({ handle: (key, handler) => channels.set(key, handler) }, { service: { get: async () => ctrl } })
    const clear = channels.get('yan:subagents:clear')
    await clear([])
    ok(ctrl.list().length === 2, '空选择不清除任何记录')
    await clear(['sub-11'])
    ok(ctrl.list().map(run => run.id).join() === 'sub-12', '只隐藏选中的记录')
    await clear()
    ok(!ctrl.list().length && total(ctrl.list(), ctrl.clearedUsage()).cost === 3, '省略选择时清除全部并保留花费')
  })

  await withTestDir('inkstone-cleared-bad-', async (dir) => {
    await writeFile(join(dir, 'cleared-usage.json'), '{bad')
    const history = new SubagentHistory(dir)
    await history.load()
    ok(history.clearedUsage().length === 0, '账目文件损坏时按空处理')
  })

  const { consumeSubagentPush } = await compile('src/renderer/src/state/push-consumers.ts')
  const view = { subagents: [record('sub-1', 'a', 1), record('sub-2', 'a', 2)], clearedSubagentUsage: [] }
  const push = (id) => consumeSubagentPush({ ch: 'subagent-remove', payload: id }, view, { set: (patch) => Object.assign(view, patch) })
  push('sub-1')
  ok(view.subagents.length === 1 && total(view.subagents, view.clearedSubagentUsage).cost === 3, '收到删除推送时费用不闪降')
  push('sub-1')
  ok(total(view.subagents, view.clearedSubagentUsage).cost === 3, '重复的删除推送不重复计费')

  await withTestDir('inkstone-live-usage-', async dir => {
    const ctrl = new SubagentController({ cwd: dir, archiveDir: dir, onChange() {}, pruneHistory: () => false })
    await ctrl.loadHistory()
    const run = record('sub-finished', 'pending:r1', 2, {
      parentRunId: 'r1', parentGeneration: 4, workspace: { rootCwd: dir },
      reviewDecided: true, worktreeDone: true, userMessages: [], pendingMessages: []
    })
    ctrl.runs.set(run.id, run)
    const view = (id = 'pending:r1') => total(ctrl.list(), ctrl.clearedUsage(), id)
    ok(view().total === 1 && view().cost === 2, '已结束的任务仍在父会话的列表中')
    const adopt = parentGeneration => ctrl.adoptParentSession({
      parentRunId: 'r1', parentGeneration, fromSessionId: 'pending:r1', toSessionId: 'official'
    })
    await adopt(5)
    ok(!view('official').cost && view().cost === 2, '重复使用运行标识的新一代不能认领旧花费')
    await adopt(4)
    ok(view('official').cost === 2 && !view().cost, '先转正时未清的花费跟随原父会话')
    await ctrl.clearFinished([run.id])
    const settled = view('official')
    ok(!settled.total && settled.cost === 2 && settled.tokens === 1120, '清除完成时列表消失且用量只计算一次')
    await adopt(5)
    ok(view('official').cost === 2 && !view().cost, '陈旧的转正通知不改变已清费用')
  })

  await withTestDir('inkstone-legacy-usage-', async dir => {
    const old = record('sub-legacy', 'a', 0, { hidden: true, usage: { totalTokens: 17, cost: 1.25 } })
    await writeFile(join(dir, 'sub-legacy.json'), JSON.stringify(old))
    await writeFile(join(dir, 'cleared-usage.json'), JSON.stringify({ version: 1, usage: [
      { parentSessionId: 'a', tokens: 11, cost: 2 },
      { parentSessionId: 'b', tokens: 7, cost: 3 }
    ] }))
    const history = new SubagentHistory(dir)
    await history.load()
    const metrics = total([], history.clearedUsage())
    ok(!history.list().length && metrics.tokens === 28 && metrics.cost === 3.25, '旧版隐藏记录只有 totalTokens 时与同会话旧账合并')
    ok(total([], history.clearedUsage(), 'b').cost === 3, '旧账本其他会话保持独立')
  })

  const runs = [record('sub-1', 'a', 1), record('sub-2', 'a', 2)]
  const cleared = mergeClearedUsage([clearedUsageOf(runs[0])])
  const first = total(runs, [])
  ok(total(runs, cleared) !== first && total(runs, cleared).cost === 4, '清除账目变化时缓存失效')
  ok(mergeClearedUsage([{ tokens: 5, cost: 1 }, { parentSessionId: 'a', tokens: 0, cost: 0 }, { parentSessionId: 'a', tokens: Number.NaN, cost: -1 }]).length === 0, '没有归属或没有有效用量的不入账')
})
