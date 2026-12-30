import './lib/test-isolate.mjs'
import { electronStub, runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  await runTaskPlanStoreTests(ok, await compile('src/main/task-plan-store.ts'))
  await runAgentTaskPlanTests(ok, compile)
})

async function runAgentTaskPlanTests(ok, compile) {
  const { mkdir, mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const root = await mkdtemp(join(tmpdir(), 'yan-agent-task-plan-'))
  const prevData = process.env.YAN_DATA_DIR
  process.env.YAN_DATA_DIR = join(root, 'data')
  try {
    const cwd = join(root, 'project')
    await mkdir(cwd, { recursive: true })
    const { AgentController } = await compile('src/main/agent.ts', {
      external: ['@modelcontextprotocol/*'],
      plugins: [electronStub({ userData: process.env.YAN_DATA_DIR })]
    })
    const store = await compile('src/main/task-plan-store.ts')
    const agent = new AgentController({ push: () => undefined, cwd })
    agent.state = { sessionId: 'agent-plan-s1', cwd }
    agent.refreshTodos = async () => undefined

    const setRes = await agent.applyTaskPlan({
      action: 'set',
      scope: '迁移配置并回归',
      items: [
        { text: '一', status: 'running' },
        { text: '二' },
        { text: '三' },
        { text: '四' }
      ],
      operationId: 'ag-op-1'
    })
    const afterSet = await store.currentTaskPlan('agent-plan-s1')
    ok(afterSet.state.scope === '迁移配置并回归' && setRes.data.scope === '迁移配置并回归', 'AgentController.applyTaskPlan 透传 set 的 scope', JSON.stringify({ stored: afterSet.state, data: setRes.data }))

    const advRes = await agent.applyTaskPlan({
      action: 'advance',
      done: [1, 2],
      start: 4,
      scope: '进入收尾',
      operationId: 'ag-op-2'
    })
    const afterAdv = await store.currentTaskPlan('agent-plan-s1')
    ok(
      afterAdv.state.scope === '进入收尾' &&
      afterAdv.state.todos[0].done === true &&
      afterAdv.state.todos[1].done === true &&
      afterAdv.state.todos[2].status !== 'running' &&
      afterAdv.state.todos[3].status === 'running' &&
      advRes.data.scope === '进入收尾',
      'AgentController.applyTaskPlan 透传 advance 的 done / start / scope',
      JSON.stringify(afterAdv.state)
    )

    // 运行时非法类型校验：done/start 非法应拒绝，非字符串 scope 不崩溃也不误覆盖
    const badDone = await agent.applyTaskPlan({ action: 'advance', done: '1', operationId: 'ag-op-3' }).then(() => null, (e) => e)
    const badStart = await agent.applyTaskPlan({ action: 'advance', start: '2', operationId: 'ag-op-4' }).then(() => null, (e) => e)
    ok(badDone?.code === 'bad_index' && badStart?.code === 'bad_index', 'applyTaskPlan 对非法运行时 done/start 报错拒绝', JSON.stringify({ badDone: badDone?.code, badStart: badStart?.code }))

    await agent.applyTaskPlan({ action: 'advance', scope: 123, operationId: 'ag-op-5' })
    const afterNonStringScope = await store.currentTaskPlan('agent-plan-s1')
    ok(afterNonStringScope.state.scope === '进入收尾', '非字符串 scope 被安全忽略，保留原 scope')
  } finally {
    if (prevData === undefined) delete process.env.YAN_DATA_DIR
    else process.env.YAN_DATA_DIR = prevData
    await rm(root, { recursive: true, force: true })
  }
}

export async function runTaskPlanStoreTests(ok, store) {
  const {
    applyTaskPlanOperation,
    currentTaskPlan,
    readTaskPlanLog,
    taskPlanLogPath,
    TaskPlanStoreError
  } = store
  const { chmod, mkdir, mkdtemp, readFile, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')

  console.log('\n--- 宿主任务服务（S3） ---')

  const root = await mkdtemp(join(tmpdir(), 'yan-task-plan-'))
  const dir = join(root, 'task-plans')
  const at = { dir }
  const commit = async (sessionId, action, extra = {}, round = 1) => {
    const res = await applyTaskPlanOperation({
      sessionId,
      round,
      request: { action, operationId: `op-${++seq}-${sessionId}`, ...extra },
      opts: at
    })
    if (!res.ok) throw new Error(`意外失败：${res.code} ${res.message}`)
    return res
  }
  let seq = 0

  try {
    {
      const cur = await currentTaskPlan('empty-session', at)
      ok(cur.state.todos.length === 0 && cur.state.revision === 0, '没写过 → 空计划（revision 0）')
      ok(cur.record === null, '空会话没有记录')
      ok((await readTaskPlanLog('empty-session', at)).length === 0, '文件不存在 → 空日志（不是错误）')
    }

    {
      const res = await commit('s1', 'set', { items: [{ text: '甲' }, { text: '乙', done: true }] }, 3)
      ok(res.replayed === false, '首次提交不是重放')
      ok(res.state.revision === 1, '首次提交 revision = 1')

      const lines = (await readFile(taskPlanLogPath('s1', dir), 'utf8')).split('\n').filter(Boolean)
      ok(lines.length === 1, `磁盘上多了一行（实际 ${lines.length} 行）`)
      const row = JSON.parse(lines[0])
      ok(row.data?.schemaVersion === 1, '行里带 schemaVersion（漏了读回来会读歪）')
      ok(row.data?.todos?.length === 2 && row.data.todos[1].done === true, '行里是提交后的完整清单')
      ok(row.round === 3, `行里记下了当时的轮次（实际 ${row.round}）`)
      ok(typeof row.at === 'string' && row.at.length > 0, '行里有提交时间（诊断用）')
      ok(row.id === res.state.operationId, '行的 id 就是这次操作的 operationId')
    }

    {
      const first = await commit('s2', 'add', { items: [{ text: '唯一' }] })
      const replay = await applyTaskPlanOperation({
        sessionId: 's2',
        round: 1,
        request: { action: 'add', items: [{ text: '唯一' }], operationId: first.state.operationId },
        opts: at
      })
      ok(replay.ok && replay.replayed === true, '同 operationId 重放被识别')
      ok(replay.ok && replay.changed.length === 0, '重放回的 changed 为空（没有真的再改一次）')
      ok(replay.ok && replay.state.revision === first.state.revision, '重放不涨 revision')
      const lines = (await readFile(taskPlanLogPath('s2', dir), 'utf8')).split('\n').filter(Boolean)
      ok(lines.length === 1, `重放没有多写一行（实际 ${lines.length} 行）`)
      const todos = (await currentTaskPlan('s2', at)).state.todos
      ok(todos.length === 1, `重放没有重复 add（清单仍是 1 项，实际 ${todos.length}）`)
    }

    {
      const [a, b] = await Promise.all([
        applyTaskPlanOperation({
          sessionId: 's3',
          round: 1,
          request: { action: 'add', items: [{ text: '第一个' }], operationId: 'op-s3-a' },
          opts: at
        }),
        applyTaskPlanOperation({
          sessionId: 's3',
          round: 1,
          request: { action: 'add', items: [{ text: '第二个' }], operationId: 'op-s3-b' },
          opts: at
        })
      ])
      ok(a.ok && b.ok, '两次并发提交都成功')
      ok(
        a.ok && b.ok && new Set([a.state.revision, b.state.revision]).size === 2,
        '两次提交拿到**不同** revision（说明第二个读到了第一个的结果）'
      )
      const todos = (await currentTaskPlan('s3', at)).state.todos
      ok(todos.length === 2, `清单是 2 项（漏了串行会只剩 1 项，实际 ${todos.length}）`)
      const lines = (await readFile(taskPlanLogPath('s3', dir), 'utf8')).split('\n').filter(Boolean)
      ok(lines.length === 2, '两次提交写了两行')
    }

    {
      const before = await readFile(taskPlanLogPath('s3', dir), 'utf8')
      const bad = await applyTaskPlanOperation({
        sessionId: 's3',
        round: 1,
        request: { action: 'complete', index: 99, operationId: 'op-s3-bad' },
        opts: at
      })
      ok(!bad.ok && bad.code === 'index_out_of_range', '越界被拒（可读错误码）')
      ok((await readFile(taskPlanLogPath('s3', dir), 'utf8')) === before, '失败后文件一个字节没变')
      ok((await currentTaskPlan('s3', at)).state.revision === 2, '失败不涨 revision')
    }

    {
      const before = await readFile(taskPlanLogPath('s3', dir), 'utf8')
      await commit('s3', 'complete', { index: 1 })
      const after = await readFile(taskPlanLogPath('s3', dir), 'utf8')
      ok(after.startsWith(before), '旧内容作为前缀逐字节保留（只追加）')
      ok(after.length > before.length, '文件确实变长了')
    }

    {
      const path = taskPlanLogPath('s4', dir)
      await commit('s4', 'add', { items: [{ text: '好行' }] })
      const good = await readFile(path, 'utf8')
      await writeFile(
        path,
        good + '{ 这不是 JSON\n' + '{"id":"x","data":{"todos":"不是数组"}}\n' + good.split('\n')[0] + '\n',
        'utf8'
      )
      const records = await readTaskPlanLog('s4', at)
      ok(records.length === 2, `坏行被跳过、好行都读回（实际 ${records.length} 条）`)
      const cur = await currentTaskPlan('s4', at)
      ok(cur.state.todos.length === 1 && cur.state.todos[0].text === '好行', '当前状态仍读得出来')
      const next = await commit('s4', 'add', { items: [{ text: '接着写' }] })
      ok(next.state.revision === 2, `坏行不影响 revision 递增（实际 ${next.state.revision}）`)
    }

    {
      await commit('s5-a', 'add', { items: [{ text: 'A 的' }] })
      await commit('s5-b', 'add', { items: [{ text: 'B 的' }] })
      const a = (await currentTaskPlan('s5-a', at)).state.todos
      const b = (await currentTaskPlan('s5-b', at)).state.todos
      ok(a.length === 1 && a[0].text === 'A 的', 'A 会话读到自己的清单')
      ok(b.length === 1 && b[0].text === 'B 的', 'B 会话读到自己的清单（没有串数据）')
      ok(
        taskPlanLogPath('s5-a', dir) !== taskPlanLogPath('s5-b', dir),
        '两个会话各写一个文件'
      )
    }

    {
      const path = taskPlanLogPath('s6', dir)
      await commit('s6', 'add', { items: [{ text: '先写成功' }] })
      const before = await readFile(path, 'utf8')
      await chmod(path, 0o444)
      let caught = null
      try {
        await commit('s6', 'add', { items: [{ text: '写不进去' }] })
      } catch (err) {
        caught = err
      }
      ok(
        caught instanceof TaskPlanStoreError && caught.code === 'write_failed',
        `写不进去时报 write_failed（实际 ${caught ? caught.code : '没报错'}）`
      )
      ok((await readFile(path, 'utf8')) === before, '失败后文件内容没变')
      await chmod(path, 0o666)

      await mkdir(join(dir, 's7.jsonl'), { recursive: true })
      let readCaught = null
      try {
        await currentTaskPlan('s7', at)
      } catch (err) {
        readCaught = err
      }
      ok(
        readCaught instanceof TaskPlanStoreError && readCaught.code === 'read_failed',
        `读不了时报 read_failed（不能退化成空清单）`
      )
    }

    {
      let caught = null
      try {
        await currentTaskPlan('../逃逸', at)
      } catch (err) {
        caught = err
      }
      ok(
        caught instanceof TaskPlanStoreError && caught.code === 'bad_session_id',
        '带路径分隔符的会话 id 被拒（不写到别的目录去）'
      )
      let caught2 = null
      try {
        await currentTaskPlan('pending:runner-1', at)
      } catch (err) {
        caught2 = err
      }
      ok(
        caught2 instanceof TaskPlanStoreError && caught2.code === 'bad_session_id',
        '会话就绪前的 pending id 被拒（那份清单不知道该属于谁）'
      )
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
