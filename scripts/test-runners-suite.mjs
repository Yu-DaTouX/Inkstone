import { runSuite, deferred, sleep, waitFor } from './lib/test-suite.mjs'
import { readFile } from 'node:fs/promises'

await runSuite(import.meta.url, async (ok, compile) => {
  const { RunnerRegistry } = await compile('src/main/runners.ts')
  const { canReclaimIdle } = await compile('src/main/runner-reclaim.ts')

  const harness = (options = {}, { initialConn = 'ready' } = {}) => {
    const agents = []
    const controls = new Map()
    let nextStartGate = null
    const registry = new RunnerRegistry({
      limit: 4,
      ...options,
      createAgent: (id, cwd) => {
        const startGate = nextStartGate
        nextStartGate = null
        const ctl = controls.get(id) ?? { sessionId: `session-${id}`, file: undefined, running: false, bash: false, terminal: false, pendingUi: 0, queue: { steering: [], followUp: [] } }
        controls.set(id, ctl)
        const agent = {
          id, cwd, conn: initialConn, stopGate: null, switchGate: null,
          calls: { start: 0, stop: 0, newSession: 0, switchSession: [] },
          state: { sessionId: ctl.sessionId, sessionFile: ctl.file, isAgentRunning: ctl.running, isStreaming: false, isCompacting: false, pendingMessageCount: 0, cwd },
          getState() { return { ...this.state, sessionId: ctl.sessionId ?? this.state.sessionId, sessionFile: ctl.file ?? this.state.sessionFile, isAgentRunning: ctl.running || this.state.isAgentRunning } },
          getPendingUiCount() { return ctl.pendingUi },
          hasRunningBash() { return ctl.bash },
          hasPendingTerminalWork() { return ctl.terminal },
          getConn() { return { state: this.conn, detail: '' } },
          setRunnerGeneration() {},
          queueSnapshot() { return ctl.queue },
          async restoreQueueSnapshot() { return { ok: true } },
          async start() { this.calls.start++; if (startGate) await startGate.promise; this.conn = 'ready'; return { ok: true } },
          async stop() { this.calls.stop++; if (this.stopGate) await this.stopGate.promise; this.conn = 'exited' },
          async switchSession(file) {
            this.calls.switchSession.push(file)
            if (this.switchGate) await this.switchGate.promise
            ctl.file = file; ctl.sessionId = `id:${file}`
            this.state = { ...this.state, sessionFile: file, sessionId: `id:${file}` }
            return { ok: true }
          },
          async newSession() {
            this.calls.newSession++
            ctl.file = undefined; ctl.sessionId = `new:${id}`
            this.state = { ...this.state, sessionFile: undefined, sessionId: `new:${id}` }
            return { ok: true }
          }
        }
        agents.push(agent)
        return agent
      }
    })
    return { registry, agents, controls, holdNextStart: (g) => { nextStartGate = g } }
  }

  {
    const { registry, agents } = harness()
    await registry.select({ cwd: 'C:/A', sessionFile: 'C:/A/a.jsonl' })
    const writes = []
    agents[0].pendingUiRequests = () => []
    agents[0].respondUiResult = async response => { writes.push(response); return { ok: true } }
    const answer = await registry.respondUiResult({ id: 'expired-from-B', value: 'late' })
    ok(!answer?.ok && !writes.length, '找不到原问题时不向当前实例投递迟到答复')
    await registry.stopAll()
  }

  const settled = async (promise, ms = 30) => {
    let done = false
    void promise.then(() => { done = true }, () => { done = true })
    await sleep(ms)
    return done
  }

  // 1. restart-agent-pending (refreshInstances / refreshStale / noteStateChange / index.ts contract)
  {
    let subagents = new Set()
    const refreshed = [], failed = [], reloaded = []
    const { registry, agents, controls } = harness({
      hasRunningSubagents: (sid) => subagents.has(sid),
      onRefreshed: (id) => refreshed.push(id),
      onRefreshFailed: (id, error) => failed.push({ id, error }),
      afterReload: async (agent, before) => { reloaded.push({ agent, before }) }
    })
    const a = await registry.select({ cwd: 'C:/proj/a', sessionFile: 'C:/s/a.jsonl' })
    const b = await registry.select({ cwd: 'C:/proj/b', sessionFile: 'C:/s/b.jsonl', activate: false })
    controls.get(b.id).terminal = true
    const c = await registry.select({ cwd: 'C:/proj/c', activate: false })
    controls.get(b.id).terminal = false
    const [a0, b0, c0] = [registry.agentOf(a.id), registry.agentOf(b.id), registry.agentOf(c.id)]
    controls.get(a.id).terminal = true
    ok(!registry.hasBusy() && registry.hasPendingWorkExcept(), '后台终端待办使 hasPendingWorkExcept 为真')
    const before = agents.length
    const outcome = await registry.refreshInstances()
    ok(outcome.deferred.join() === a.id && registry.agentOf(a.id) === a0 && !a0.calls.stop, '有待办实例延后不停止')
    ok(registry.agentOf(b.id) !== b0 && b0.calls.stop === 1 && registry.agentOf(b.id).calls.switchSession.includes('C:/s/b.jsonl') && registry.agentOf(c.id) !== c0 && registry.agentOf(c.id).calls.newSession === 1 && outcome.restarted.length === 2 && agents.length === before + 2, '无待办实例立即重建并接回会话')
    ok(reloaded.length === 1 && reloaded[0].agent === registry.agentOf(b.id) && reloaded[0].before.unsaved === true && registry.pendingRefreshIds().join() === a.id, 'afterReload 补推与待刷新登记正确')
    await registry.refreshStale()
    ok(registry.agentOf(a.id) === a0 && refreshed.length === 0, '待办未清空不刷新')
    controls.get(a.id).queue = { steering: ['排队消息'], followUp: [] }
    controls.get(a.id).terminal = false
    registry.noteStateChange(a.id)
    await new Promise((r) => setImmediate(r))
    ok(registry.agentOf(a.id) === a0, '有排队消息仍不重启')
    controls.get(a.id).queue = { steering: [], followUp: [] }
    registry.noteStateChange(a.id)
    await waitFor(() => registry.agentOf(a.id) !== a0, 3000, 10)
    ok(registry.agentOf(a.id) !== a0 && a0.calls.stop === 1 && registry.agentOf(a.id).calls.switchSession.includes('C:/s/a.jsonl') && refreshed.join() === a.id && registry.pendingRefreshIds().length === 0 && failed.length === 0, '待办清空后自动补刷新')
    subagents = new Set([controls.get(b.id).sessionId])
    const second = await registry.refreshInstances()
    ok(second.deferred.includes(b.id) && second.restarted.length === 2, '运行中子代理延后刷新')
    subagents = new Set()
    await registry.refreshStale()
    ok(registry.pendingRefreshIds().length === 0 && refreshed.includes(b.id), '子代理结束后补刷新')
    const source = await readFile('src/main/index.ts', 'utf8')
    const start = source.indexOf('async function restartAgent('), end = source.indexOf('function registerIpc()', start)
    const body = source.slice(start, end)
    ok(start > 0 && body.includes('refreshInstances()') && !body.includes('hasBusy()') && !body.includes('setTimeout') && /registry\.size === 0\)\s*\{\s*await registry\.stopAll\(\)/.test(body) && body.includes('配置已保存') && body.includes('Settings saved'), 'index.ts restartAgent 按实例刷新并带双语提示')
  }

  // 2. sessionHasPendingWork
  {
    let subagents = new Set()
    const { registry, controls } = harness({ hasRunningSubagents: (sid) => subagents.has(sid) })
    const one = await registry.select({ cwd: 'C:/proj/one' })
    const two = await registry.select({ cwd: 'C:/proj/two' })
    const s1 = controls.get(one.id), s2 = controls.get(two.id)
    ok(!registry.sessionHasPendingWork(s1.sessionId) && !registry.sessionHasPendingWork('unknown'), '空闲或未知会话无待办')
    for (const [label, set, clear] of [
      ['running', () => { s1.running = true }, () => { s1.running = false }],
      ['bash', () => { s1.bash = true }, () => { s1.bash = false }],
      ['queue', () => { s1.queue = { steering: ['x'], followUp: [] } }, () => { s1.queue = { steering: [], followUp: [] } }],
      ['terminal', () => { s1.terminal = true }, () => { s1.terminal = false }],
      ['subagent', () => { subagents = new Set([s1.sessionId]) }, () => { subagents = new Set() }],
      ['pendingUi', () => { s1.pendingUi = 1 }, () => { s1.pendingUi = 0 }]
    ]) {
      set()
      ok(registry.sessionHasPendingWork(s1.sessionId) && !registry.sessionHasPendingWork(s2.sessionId), `${label} 计为待办且不影响其他会话`)
      clear()
    }
    s2.running = true
    ok(!registry.hasPendingWorkExcept(two.id) && registry.hasPendingWorkExcept(one.id), 'hasPendingWorkExcept 与 sessionHasPendingWork 判据一致')
    await registry.stopAll()
  }

  // 3. limit & preview deferral
  {
    const { registry, agents } = harness({ limit: 2 })
    const a = await registry.select({ cwd: 'E:/p', sessionFile: 'a.jsonl' })
    registry.agentOf(a.id).state.isAgentRunning = true
    const b = await registry.select({ cwd: 'E:/q', sessionFile: 'b.jsonl' })
    registry.agentOf(b.id).state.isAgentRunning = true
    const view = await registry.select({ cwd: 'E:/r', sessionFile: 'c.jsonl', preview: true })
    const send = await registry.select({ cwd: 'E:/r', sessionFile: 'c.jsonl' })
    ok(view.ok && view.deferred && view.deferredReason === 'limit' && registry.size === 2 && agents.length === 2 && !send.ok && send.error.includes('上限'), '达上限时预览只读延后、发送才报错')
    registry.agentOf(b.id).state.isAgentRunning = false
    const after = await registry.select({ cwd: 'E:/r', sessionFile: 'c.jsonl' })
    ok(after.ok && after.via === 'reuse' && after.id === b.id, '实例空闲后复用')
  }
  {
    const { registry } = harness({ limit: 2 })
    const a = await registry.select({ cwd: 'E:/p', sessionFile: 'a.jsonl' })
    const b = await registry.select({ cwd: 'E:/p', sessionFile: 'b.jsonl', activate: false })
    await registry.select({ cwd: 'E:/p', sessionFile: 'a.jsonl' })
    ok(registry.admitExecute(a.id).ok, 'a 拿到执行占位')
    const preview = await registry.select({ cwd: 'E:/r', sessionFile: 'c.jsonl', preview: true })
    const next = await registry.select({ cwd: 'E:/r', sessionFile: 'c.jsonl' })
    const own = await registry.select({ cwd: 'E:/s', sessionFile: 'd.jsonl' })
    ok(preview.ok && preview.deferred && preview.deferredReason === 'preview' && next.ok && !next.deferred && next.id === b.id && own.ok && own.id !== a.id, '预览延后、激活复用空闲且不抢占位实例')
  }

  // 4. ready-hit fast path vs starting/switching serialization
  {
    const { registry, agents, holdNextStart } = harness({}, { initialConn: 'connecting' })
    const ready = await registry.select({ cwd: 'C:/a', sessionFile: 'C:/s/ready.jsonl' })
    const slowGate = deferred()
    holdNextStart(slowGate)
    const slow = registry.select({ cwd: 'C:/b', sessionFile: 'C:/s/slow.jsonl' })
    await sleep(10)
    const back = registry.select({ cwd: 'C:/a', sessionFile: 'C:/s/ready.jsonl' })
    ok(await settled(back), '切回已就绪会话不排在慢启动后面')
    const hit = await back
    slowGate.release()
    ok(hit.ok && hit.via === 'hit' && hit.id === ready.id && (await slow).ok && registry.activeRunnerId === ready.id, '快速命中且慢选择完成后不覆盖新视图')
  }
  {
    const { registry, agents, holdNextStart } = harness({}, { initialConn: 'connecting' })
    const blocker = deferred()
    holdNextStart(blocker)
    const first = registry.select({ cwd: 'C:/x', sessionFile: 'C:/s/first.jsonl' })
    await sleep(10)
    const same = registry.select({ cwd: 'C:/x', sessionFile: 'C:/s/first.jsonl' })
    ok(!(await settled(same)), '启动中实例不走快速命中')
    blocker.release()
    const [a, b] = await Promise.all([first, same])
    ok(a.ok && b.ok && b.id === a.id && agents.length === 1, '启动完成后命中同一实例')
  }
  {
    const { registry, agents } = harness({}, { initialConn: 'connecting' })
    await registry.select({ cwd: 'C:/r', sessionFile: 'C:/s/one.jsonl' })
    await registry.select({ cwd: 'C:/q', sessionFile: 'C:/s/other.jsonl' })
    agents[0].switchGate = deferred()
    const reuse = registry.select({ cwd: 'C:/r', sessionFile: 'C:/s/two.jsonl' })
    await sleep(10)
    const old = registry.select({ cwd: 'C:/r', sessionFile: 'C:/s/one.jsonl' })
    ok(agents[0].calls.switchSession.at(-1) === 'C:/s/two.jsonl' && !(await settled(old)), '复用切换中的实例不走快速命中')
    agents[0].switchGate.release()
    const [reused, back] = await Promise.all([reuse, old])
    ok(reused.ok && reused.sessionId === 'id:C:/s/two.jsonl' && back.ok && back.sessionId === 'id:C:/s/one.jsonl' && registry.agentOf(back.id).getState().sessionFile === 'C:/s/one.jsonl', '复用与切回按序生效')
  }

  // 5. stop placeholders, parallel stopAll, queue flush failure, timeout, stopBySessionFile, dead relaunch, alias, idle reclaim
  {
    const { registry, agents } = harness({ limit: 3 })
    const first = await registry.select({ cwd: 'C:/p/a', sessionFile: 'C:/s/one.jsonl' })
    agents[0].stopGate = deferred()
    const stopping = registry.stopOne(first.id)
    await Promise.resolve()
    const second = registry.select({ cwd: 'C:/p/a', sessionFile: 'C:/s/one.jsonl' })
    await sleep(30)
    ok(registry.size === 0 && agents.length === 1 && registry.hasBusyCwd('C:/p/a') && !registry.hasBusyCwd('C:/p/a', first.id), 'stop 挂起期间保留目录占位且不重开')
    agents[0].stopGate.release()
    const reopened = await second
    ok((await stopping) === true && reopened.ok && reopened.via === 'new' && agents.length === 2 && !registry.hasBusyCwd('C:/p/a'), '停止完成后才开新实例并释放占位')
    await registry.stopAll()
  }
  {
    const { registry, agents } = harness({ limit: 3 })
    await registry.select({ cwd: 'C:/p/a', sessionFile: 'C:/s/a.jsonl' })
    await registry.select({ cwd: 'C:/p/b', sessionFile: 'C:/s/b.jsonl' })
    for (const a of agents) a.stopGate = deferred()
    let finished = false
    const stopping = registry.stopAll({ parallel: true }).then(() => { finished = true })
    ok(agents.every((a) => a.calls.stop === 1), 'parallel stopAll 同时关闭所有实例')
    agents[0].stopGate.release()
    await Promise.resolve()
    ok(!finished && registry.hasBusyCwd('C:/p/b'), '未关闭实例继续保留占位')
    agents[1].stopGate.release()
    await stopping
    ok(registry.size === 0 && !registry.hasBusyCwd('C:/p/b'), '全部结束后清空占位')
  }
  {
    const { registry, agents } = harness({ limit: 3 })
    await registry.select({ cwd: 'C:/p/a', sessionFile: 'C:/s/a.jsonl' })
    await registry.select({ cwd: 'C:/p/b', sessionFile: 'C:/s/b.jsonl' })
    agents.forEach((a, i) => { a.needsQueueSaveCheck = () => i === 0; a.flushQueue = async () => { throw new Error('queue save failed') } })
    const failure = await registry.flushQueuesBeforeExit().then(() => '', (e) => e.message)
    ok(registry.needsQueueSaveCheck() && failure === 'queue save failed' && registry.size === 2 && agents.every((a) => !a.calls.stop), '退出队列预检失败不关闭实例')
    agents[0].stop = async () => { throw new Error('final flush failed') }
    const stopped = await registry.stopAll({ parallel: true }).then(() => '', (e) => e.message)
    ok(stopped === 'final flush failed' && agents[1].calls.stop === 1, 'stop 异常传出且其他实例仍清理')
  }
  {
    const { registry, agents } = harness({ limit: 3 })
    const first = await registry.select({ cwd: 'C:/p/a', sessionFile: 'C:/s/one.jsonl' })
    agents[0].stopGate = deferred()
    const stopping = registry.stopOne(first.id)
    const preview = await registry.select({ cwd: 'C:/p/a', sessionFile: 'C:/s/one.jsonl', preview: true })
    const other = registry.select({ cwd: 'c:\\P\\A', sessionFile: 'C:/s/two.jsonl' })
    await sleep(30)
    ok(preview.deferredReason === 'stopping', '停止占位不是同目录写冲突')
    ok(preview.ok && preview.deferred && agents.length === 2 && (await other).ok, '停止期间同会话预览延后、同目录另一会话不受阻')
    agents[0].stopGate.release(); await stopping; await registry.stopAll()
  }
  {
    const { registry, agents } = harness({ limit: 3, stopWaitMs: 40 })
    const first = await registry.select({ cwd: 'C:/p/a', sessionFile: 'C:/s/one.jsonl' })
    agents[0].stopGate = deferred()
    const stopping = registry.stopOne(first.id)
    const result = await registry.select({ cwd: 'C:/p/a', sessionFile: 'C:/s/one.jsonl' })
    ok(!/工作目录|working folder/.test(result.error), '停止超时不误指同目录其他任务')
    ok(!result.ok && !!result.error && agents.length === 1 && registry.hasBusyCwd('C:/p/a'), '等待停止超时报错并保留占位')
    agents[0].stopGate.release(); await stopping
    ok(!registry.hasBusyCwd('C:/p/a'), '真正停止后释放占位')
    await registry.stopAll()
  }
  {
    const { registry, agents } = harness({ limit: 3 })
    await registry.select({ cwd: 'C:/p/a', sessionFile: 'C:/s/one.jsonl' })
    agents[0].stopGate = deferred()
    const stopping = registry.stopBySessionFile('c:\\s\\ONE.jsonl')
    await Promise.resolve()
    const again = registry.stopBySessionFile('C:/s/one.jsonl')
    ok(!(await settled(again)), '重复 stopBySessionFile 等待进行中的停止')
    agents[0].stopGate.release()
    ok((await stopping) === true && (await again) === true && agents[0].calls.stop === 1, 'stopBySessionFile 路径别名去重只停一次')
    await registry.stopAll()
  }
  {
    const { registry, agents } = harness({ limit: 3 })
    const file = 'C:/s/pending.jsonl'
    const first = await registry.select({ cwd: 'C:/p/a', sessionFile: file })
    const gate = deferred()
    const error = new Error('final queue flush failed')
    agents[0].stop = async () => { await gate.promise; throw error }
    const stopping = registry.stopOne(first.id).catch(e => e)
    const deleting = registry.stopBySessionFile(file).catch(e => e)
    gate.release()
    ok(await stopping === error && await deleting === error, '删除等待并发停止时必须收到同一失败，不可继续移走会话')
    await registry.stopAll()
  }
  {
    const { registry, agents } = harness({ limit: 3 })
    const a = await registry.select({ cwd: 'C:/p/a', sessionFile: 'C:/s/a.jsonl' })
    const b = await registry.select({ cwd: 'C:/p/b', sessionFile: 'C:/s/b.jsonl' })
    agents[0].switchGate = deferred()
    const switching = registry.select({ cwd: 'C:/p/a', sessionFile: 'C:/s/c.jsonl' })
    await sleep(20)
    await registry.stopOne(a.id)
    agents[0].switchGate.release()
    const result = await switching
    ok(!result.ok && registry.activeRunnerId === b.id && agents[0].calls.switchSession.length === 2, '复用期间被停止后失败且不改 activeRunnerId')
    await registry.stopAll()
  }
  {
    const { registry, agents } = harness({ limit: 3 })
    const first = await registry.select({ cwd: 'C:/p/a', sessionFile: 'C:/s/one.jsonl' })
    agents[0].conn = 'exited'
    const hit = await registry.select({ cwd: 'C:/p/a', sessionFile: 'C:/s/one.jsonl' })
    agents[1].conn = 'error'
    const bySession = await registry.select({ sessionId: hit.sessionId, cwd: 'C:/p/a' })
    const alive = await registry.select({ cwd: 'C:/p/a', sessionFile: 'C:/s/one.jsonl' })
    ok(hit.ok && hit.id === first.id && hit.via === 'reuse' && agents[0].calls.stop === 1 && bySession.ok && agents[2].calls.switchSession[0] === 'C:/s/one.jsonl' && alive.via === 'hit' && agents.length === 3, '死/错 runner 自愈 relaunch，活 runner 直接命中')
    await registry.stopAll()
  }
  {
    const { registry, agents } = harness({ limit: 3 })
    const first = await registry.select({ cwd: 'C:/p/a', sessionFile: 'C:\\a\\b.jsonl' })
    const alias = await registry.select({ cwd: 'C:/p/a', sessionFile: 'c:/a/b.jsonl' })
    ok(alias.ok && alias.id === first.id && alias.via === 'hit' && agents.length === 1, '路径别名命中同一 runner')
    await registry.stopAll()
  }
  {
    const facts = { active: false, hidden: false, busy: false, busyCwd: false, ready: false, saved: true, queued: false, visible: false, parentProtected: false, restarting: false, lastActiveAt: 0 }
    ok(!canReclaimIdle(facts, 11 * 60_000) && canReclaimIdle({ ...facts, dead: true }, 11 * 60_000) && !canReclaimIdle({ ...facts, dead: true, busy: true }, 11 * 60_000) && !canReclaimIdle({ ...facts, dead: true, visible: true }, 11 * 60_000), 'canReclaimIdle 仅回收空闲不可见的死实例')
    let now = 0
    const { registry, agents } = harness({ limit: 3, now: () => now, isSessionVisible: () => false })
    const dead = await registry.select({ cwd: 'C:/p/d', sessionFile: 'C:/s/d.jsonl' })
    await registry.select({ cwd: 'C:/p/h', sessionFile: 'C:/s/h.jsonl' })
    agents[0].conn = 'exited'
    now = 20 * 60_000
    ok((await registry.reclaimIdle()) === dead.id && registry.size === 1, '空闲超时后回收死实例')
    await registry.stopAll()
  }
})
