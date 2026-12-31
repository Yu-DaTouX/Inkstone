import { runSuite } from './lib/test-suite.mjs'
import { join } from 'node:path'

// 待办清单：写一次，之后只说进下一步；漏勾看得见，不替模型猜
await runSuite(import.meta.url, async (ok, compile, { tempDir }) => {
  const TP = await compile('src/shared/task-plan.ts', { platform: 'neutral' })
  const store = await compile('src/main/task-plan-store.ts')
  const { applyTaskRequest, closingTask, emptyTaskPlan, endsWithQuestion, skippedTasks, taskNotes } = TP
  const mark = (todos) => todos.map((t) => (t.done ? 'x' : t.status === 'running' ? '>' : t.status === 'blocked' ? '!' : '-')).join('')
  let seq = 0
  const step = (prev, request, sameRound) => applyTaskRequest(prev, { action: 'update', operationId: `op${++seq}`, ...request }, sameRound)
  const walk = (start, ...requests) => requests.reduce((state, request) => {
    const next = step(state, request)
    if (!next.ok) throw new Error(`${next.code} ${next.message}`)
    return next.state
  }, start)
  const five = walk(emptyTaskPlan(), { items: ['读', '改', '测', '截图', '报告'] })

  ok(mark(five.todos) === '>----', '写一次：第一步自动开始')
  ok(mark(walk(five, { advance: true }).todos) === 'x>---', '进下一步：上一步打勾，下一步开始')
  ok(mark(walk(five, { advance: true }, { advance: true }, { advance: true }, { advance: true }, { advance: true }).todos) === 'xxxxx', '最后一步再进下一步：全部打勾，不绕回开头')
  const many = step(five, { advance: true })
  ok(many.changed.map((c) => `${c.kind}${c.index}`).join() === 'completed1,started2', '回执照实说勾了哪步、开始了哪步')

  const jumped = walk(five, { start: 4 })
  ok(mark(jumped.todos) === '--->-' && skippedTasks(jumped.todos).join() === '1,2,3', '跳到第 4 步：没做的不会被悄悄勾上，记成漏勾')
  ok(mark(walk(jumped, { advance: true }).todos) === '---x>', '跳过之后进下一步只往后走，不绕回去')
  ok(mark(walk(jumped, { done: [1, 2] }).todos) === 'xx->-' && skippedTasks(walk(jumped, { done: [1, 2] }).todos).join() === '3', '回头补勾之后只剩真正漏的')
  ok(mark(walk(five, { done: [1, 2], start: 4 }).todos) === 'xx->-', '一次说清：勾两步、开始第 4 步')
  ok(mark(walk(five, { done: [1] }).todos) === 'x----', '只勾不说下一步：不替它决定')
  ok(mark(walk(five, { done: [1] }, { advance: true }).todos) === 'x>---', '没有正在做的时候进下一步：从最后勾过的往后')
  ok(mark(walk(five, { advance: true }, { advance: true }, { start: 1 }).todos) === '>x---', '退回前面重做')
  ok(mark(walk(five, { done: 2 }).todos) === '>x---', 'done 只给一个数也认')

  const midway = walk(five, { advance: true }, { advance: true })
  ok(mark(walk(midway, { items: ['读', '改', '再测', '测', '报告'] }).todos) === 'xx->-', '计划变了整份重写：文字没变的留着勾，正在做的还在做')
  ok(mark(walk(midway, { items: ['读', '改', '测', '截图', '报告'], advance: true }).todos) === 'xxx>-', '重写同一份顺带进下一步：照样往下走')
  ok(mark(walk(five, { items: ['新的甲', '新的乙'], advance: true }).todos) === '>-', '换了全新的清单又带 advance：第一步刚开始，不会被勾掉')
  const nextRound = (items) => mark(step(midway, { items }, false).state.todos)
  ok(nextRound(['读', '改', '新功能']) === '>--', '新一轮写的是别的活，碰巧同名的步骤不带上一轮的勾')
  ok(nextRound(['读', '改', '测', '截图', '报告', '推送']) === 'xx>---', '新一轮接着做、原来的步骤都在：勾还留着')
  ok(mark(walk(midway, { items: [{ text: '读', status: 'done' }, { text: '写', status: 'running' }] }).todos) === 'x>', '自己带了状态的照它写的来')
  ok(walk(five, { items: [] }).todos.length === 0 && mark(walk(five, { items: [], advance: true }).todos) === 'x>---', '空的 items 单独给才算清空，和进下一步一起给就当没填')
  ok(mark(walk(five, { items: ['同名', '同名', '别的'] }, { advance: true }, { items: ['同名', '同名', '别的'] }).todos) === 'x>-', '同名的步骤一个个对上')

  const refuse = (prev, request) => { const out = step(prev, request); return out.ok ? 'ok' : out.code }
  ok(refuse(five, {}) === 'empty_update' && refuse(five, { advance: false }) === 'empty_update', '什么都没说：拒绝')
  ok(refuse(emptyTaskPlan(), { advance: true }) === 'no_plan' && refuse(emptyTaskPlan(), { start: 1 }) === 'no_plan', '还没清单就要进下一步：说清楚先写一份')
  ok(refuse(five, { done: [6] }) === 'index_out_of_range' && refuse(five, { done: [1], start: 0 }) === 'bad_index', '序号不对：整次都不生效')
  ok(refuse(five, { items: ['好', ''] }) === 'empty_text' && refuse(five, { items: Array(21).fill('多') }) === 'too_many_items', '空步骤、太多步：拒绝')

  const lastStep = walk(five, { advance: true }, { advance: true }, { advance: true }, { advance: true })
  ok(closingTask(lastStep.todos) === 4 && closingTask(midway.todos) === -1, '只有正在做的是最后一步时才能收尾')
  const leapt = walk(five, { start: 5 })
  ok(closingTask(leapt.todos) === 4 && taskNotes(applyTaskRequest(leapt, { action: 'finish', operationId: 'leap' }).state.todos, false).join() === 'missed,missed,missed,missed,', '跳到最后一步收尾：前面漏的仍然写明没标')
  const finish = (state, extra = {}) => applyTaskRequest(state, { action: 'finish', operationId: `op${++seq}`, revision: state.revision, ...extra })
  ok(mark(finish(lastStep).state.todos) === 'xxxxx', '正常收尾：最后一步打勾')
  ok(finish(midway).replayed && finish(midway).state === midway, '后面还有没做的：不打勾，也不写新记录')
  ok(finish(lastStep, { revision: lastStep.revision - 1 }).replayed, '收尾时清单又变过：不动')
  ok(['要不要推送？', 'Should I push?', '**现在推吗？**', '好了。要继续吗？ '].every(endsWithQuestion) && !['改好了。', '为什么？因为漏了一行。', ''].some(endsWithQuestion), '最后一句是问句：活儿还没完')

  const notes = (state, live) => taskNotes(state.todos, live).map((note) => note?.[0] ?? '.').join('')
  ok(notes(midway, true) === '.....' && notes(midway, false) === '..s..', '在做的时候不加话；停下后写明停在哪步')
  ok(notes(jumped, true) === 'mmm..' && notes(jumped, false) === 'mmms.', '跳过没勾的一直写明')
  ok(taskNotes([{ text: '旧', done: false }, { text: '旧2', done: false }], false).every((note) => note === null), '一步都没开始的旧清单不加话')
  ok(taskNotes([{ text: 'a', done: true }, { text: 'b', done: false, status: 'blocked' }, { text: 'c', done: false, status: 'running' }], false).map(String).join() === 'null,null,stopped', '受阻的有自己的图标，不算漏勾')

  const dir = await tempDir('yan-todo-advance-')
  const opts = { dir }
  const apply = (round, request) => store.applyTaskPlanOperation({ sessionId: 's1', round, request: { action: 'update', operationId: `op${++seq}`, ...request }, opts })
  await apply(2, { items: ['甲', '乙'] })
  await apply(2, { advance: true })
  const read = async () => store.currentTaskPlan('s1', opts)
  const closed = await store.applyTaskPlanOperation({ sessionId: 's1', round: 9, request: { action: 'finish', revision: (await read()).state.revision, operationId: 'close' }, opts })
  ok(closed.ok && closed.record.round === 2 && mark((await read()).state.todos) === 'xx', '收尾记在清单自己那一轮')
  const size = (await store.readTaskPlanLog('s1', opts)).length
  await store.applyTaskPlanOperation({ sessionId: 's1', round: 2, request: { action: 'finish', operationId: 'again' }, opts })
  ok((await store.readTaskPlanLog('s1', opts)).length === size, '没有可勾的：不多写一条')
  await apply(3, { items: ['甲', '丙'] })
  ok(mark((await read()).state.todos) === '>-', '下一轮写新清单：同名的步骤也从头来')
  const legacy = join(dir, 's2.jsonl')
  const { writeFile } = await import('node:fs/promises')
  await writeFile(legacy, `${JSON.stringify({ id: 'old', round: 1, at: '', data: { schemaVersion: 1, revision: 4, operationId: 'old', todos: [{ text: '旧甲', done: true }, { text: '旧乙', done: false, status: 'running' }, { text: '旧丙', done: false }] } })}\n`)
  const carried = await store.applyTaskPlanOperation({ sessionId: 's2', round: 1, request: { action: 'update', advance: true, operationId: 'n1' }, opts })
  ok(carried.ok && mark(carried.state.todos) === 'xx>' && carried.state.revision === 5, '以前存的清单照样能往下走')
})
