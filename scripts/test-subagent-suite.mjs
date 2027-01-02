import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  // test-subagent-anchor
  {
    const { subagentAnchorIds, cachedSubagentAnchors } = await compile('src/renderer/src/features/session/subagent-list.ts')
    const live = [
        { id: 'm0', role: 'user', timestamp: 1_000 },
        { id: 'm1', role: 'assistant', timestamp: 2_000 },
        { id: 'm2', role: 'assistant', timestamp: 3_000 },
        { id: 'm3', role: 'user', timestamp: 10_000 },
        { id: 'm4', role: 'assistant', timestamp: 11_000 }
      ]
    const run = { id: 'sub-a', parentMessageId: 'm1', startedAt: 2_500 }
    ok(subagentAnchorIds(live, [run]).get('sub-a') === 'm1', '原 id 与启动时间同在一轮时保留原锚点')
    const reloaded = [
        { id: 'm0', role: 'user', timestamp: 1_000 },
        { id: 'm1', role: 'assistant', timestamp: 3_000 },
        { id: 'm2', role: 'user', timestamp: 10_000 },
        { id: 'm3', role: 'assistant', timestamp: 11_000 },
        { id: 'm4', role: 'user', timestamp: 20_000 },
        { id: 'm5', role: 'assistant', timestamp: 21_000 }
      ]
    const shifted = { id: 'sub-b', parentMessageId: 'm5', startedAt: 3_500 }
    ok(subagentAnchorIds(reloaded, [shifted]).get('sub-b') === 'm1', '重新加载后编号错位：不挂到后面的轮次，按启动时间回到原来那一轮')
    const vanished = { id: 'sub-c', parentMessageId: 'm612', startedAt: 11_500 }
    ok(subagentAnchorIds(reloaded, [vanished]).get('sub-c') === 'm3', '原 id 已不存在时按启动时间找回所在轮次')
    const idle = { id: 'sub-d', parentMessageId: 'm5', startedAt: 60_000 }
    ok(subagentAnchorIds(reloaded, [idle]).get('sub-d') === 'm5', '空闲时发起的旁路快问挂在最近一条回复下')
    const sameTurnLater = { id: 'sub-e', parentMessageId: 'm2', startedAt: 2_100 }
    ok(subagentAnchorIds(live, [sameTurnLater]).get('sub-e') === 'm2', '同一轮内稍后的消息仍算原锚点（启动时间允许少量误差）')
    ok(!subagentAnchorIds(live, [{ id: 'sub-f', startedAt: 2_500 }]).has('sub-f'), '没有父消息的子代理不额外挂到时间线上')
    ok(subagentAnchorIds([{ id: 'm0', role: 'user' }], [run]).get('sub-a') === 'm1', '消息没有时间戳时保留原 id')
    const resumed = { id: 'sub-g', parentMessageId: 'm4', startedAt: 2_500, anchoredAt: 11_200 }
    ok(subagentAnchorIds(live, [resumed]).get('sub-g') === 'm4', '续派后锚点移到发出 send 的新一轮消息，不被最初启动时间拉回旧消息')
    ok(subagentAnchorIds(live, [{ ...resumed, anchoredAt: undefined }]).get('sub-g') === 'm2', '没有续派时间时仍按启动时间回退（旧行为，作对照）')
    ok(cachedSubagentAnchors(live, [resumed]) !== cachedSubagentAnchors(live, [{ ...resumed, anchoredAt: 12_000 }]), '续派时间变化会使锚点缓存失效')
    const runs = [run]
    const first = cachedSubagentAnchors(live, runs)
    ok(cachedSubagentAnchors(live, runs) === first && cachedSubagentAnchors([...live], runs) !== first, '同一份消息和子代理列表只计算一次')
  }
  // test-subagent-push-batch
  {
    const { createSubagentPushBatch } = await compile('src/main/subagent-push-batch.ts')
    const wait = (ms) => new Promise((done) => setTimeout(done, ms))
    const make = () => {
        const pushes = []
        const remote = []
        const batch = createSubagentPushBatch({ push: (msg) => pushes.push(msg), publishRemote: (msg) => remote.push(msg) })
        return { batch, pushes, remote }
      }
    const run = (id, status = 'running', extra = {}) => ({ id, status, task: `task-${id}`, brief: 'b', ...extra })
    const patch = (id, from, extra = {}) => ({ id, run: run(id, 'running', extra), transcriptFrom: from })
    const a = make()
    a.batch.change(run('r1'))
    a.batch.change(run('r1', 'running', { step: 2 }))
    ok(a.pushes.length === 0, '运行中的变化先攒着，不立即推送')
    await wait(220)
    ok(a.pushes.length === 1 && a.pushes[0].ch === 'subagent' && a.pushes[0].payload.step === 2, '150ms 后合并成一条最新状态')
    ok(a.pushes[0].payload.task === 'task-r1', '首次推送带完整任务文本')
    a.batch.change(run('r1', 'done'))
    ok(a.pushes.length === 2 && !('task' in a.pushes[1].payload) && !('brief' in a.pushes[1].payload), '结束状态立即推送，已发过的任务文本不再重复')
    const b = make()
    b.batch.change(run('r2'), patch('r2', 0))
    b.batch.change(run('r2'), patch('r2', 3))
    await wait(220)
    ok(b.pushes.length === 2 && b.pushes.every((msg) => msg.ch === 'subagent-patch') && b.pushes[1].payload.transcriptFrom === 3, '只有增量时按顺序推送补丁')
    ok(b.pushes.every((msg) => !('task' in msg.payload.run)), '补丁里去掉任务文本')
    ok(b.remote.length === 1 && b.remote[0].ch === 'subagent' && b.remote[0].payload.task === 'task-r2', '远程端收到一条完整运行')
    const c = make()
    c.batch.change(run('r3'), patch('r3', 0))
    c.batch.change(run('r3'))
    await wait(220)
    ok(c.pushes.length === 1 && c.pushes[0].ch === 'subagent', '中途出现整条变化时改推整条，不再推补丁')
    const d = make()
    d.batch.change(run('r4'))
    d.batch.patch(patch('r4', 5))
    ok(d.pushes.length === 2 && d.pushes[0].ch === 'subagent' && d.pushes[1].ch === 'subagent-patch', '直接补丁先冲掉积压的整条再推')
    const e = make()
    e.batch.change(run('r5'))
    e.batch.remove('r5')
    ok(e.pushes.length === 1 && e.pushes[0].ch === 'subagent-remove' && e.pushes[0].payload === 'r5', '删除时丢掉积压内容并推送删除')
    e.batch.change(run('r5', 'done'))
    ok(e.pushes[1].payload.task === 'task-r5', '删除后同 id 再出现时重新带完整任务文本')
    await wait(200)
    ok(e.pushes.length === 2, '删除后计时器不再补推')
  }
  // test-subagent-retention
  {
    const { SubagentController } = await compile('src/main/subagents.ts')
    const controller = Object.create(SubagentController.prototype)
    const finished = (index, extra = {}) => ({ id: `run-${index}`, status: 'done', notified: true, reviewDecided: true, worktreeDone: true, archived: true, transcript: [], review: 'none', startedAt: index, endedAt: index, ...extra })
    const runs = []
    for (let index = 0; index < 210; index++) runs.push(finished(index))
    runs.push(finished(-1, { id: 'pending-review', review: 'pending' }))
    runs.push(finished(-2, { id: 'running', status: 'running' }))
    runs.push(finished(-3, { id: 'no-history' }))
    controller.runs = new Map(runs.map((run) => [run.id, run]))
    controller.pushedTranscript = new Map()
    controller.resuming = new Map()
    controller.reviewing = new Set()
    controller.watched = new Set()
    const pushed = []
    controller.opts = { onChange: (run) => pushed.push(run.id) }
    controller.history = { get: (id) => (id === 'no-history' ? undefined : { run: { id, status: 'done', isolation: 'shared-cwd' } }) }
    controller.trimFinished()
    ok(!controller.runs.has('run-0') && !controller.runs.has('run-9'), '超出 200 条时先移出最早结束的子代理')
    ok(controller.runs.has('run-10') && controller.runs.has('run-209'), '最近 200 条已结束子代理留在内存')
    ok(pushed.length === 10 && pushed.includes('run-0'), '移出的逐条告诉界面')
    ok(controller.runs.has('pending-review') && controller.runs.has('running') && controller.runs.has('no-history'), '待审、运行中、没有历史记录的子代理不移出')
  }
})
