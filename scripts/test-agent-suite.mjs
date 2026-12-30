import { runSuite, deferred, sleep, waitFor } from './lib/test-suite.mjs'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

await runSuite(import.meta.url, async (ok, _compile, { tempDir, withEnv, compileInline }) => {
  const root = await tempDir('yan-agent-suite-')
  const dataDir = join(root, 'data'), piDir = join(root, 'pi'), attDir = join(root, 'attachments')
  await mkdir(dataDir, { recursive: true })
  await mkdir(piDir, { recursive: true })
  await writeFile(join(dataDir, 'desktop.json'), JSON.stringify({ sessionSpeeds: { fast: true } }))

  await withEnv({ YAN_DATA_DIR: dataDir, YAN_PI_DIR: piDir, YAN_ATTACHMENTS_DIR: attDir }, async () => {
    const { AgentController, createRunsHost, remotePushPayload, pickSpareAccount } = await compileInline(
      "export { AgentController } from './src/main/agent'; export { createRunsHost } from './src/main/runs-host'; export { remotePushPayload } from './src/main/remote-host'; export { pickSpareAccount } from './src/main/account-autoswitch'",
      { electron: true, external: ['@modelcontextprotocol/*'] }
    )
    const file = join(root, 's.jsonl')
    const stateData = (extra = {}) => ({ sessionId: 's', sessionFile: file, cwd: process.cwd(), isStreaming: false, isCompacting: false, ...extra })
    const channels = (pushed, ch) => pushed.filter((e) => e.ch === ch)

    function makeCtl({ commands, observeRun, activeAccountKey, onCompact, quotaResume } = {}) {
      const pushed = [], releases = []
      const ctl = new AgentController({ quotaResume, push: (e) => pushed.push(e), cwd: process.cwd(), ...(observeRun ? { observeRun } : {}), ...(activeAccountKey ? { activeAccountKey } : {}) })
      ctl.state = stateData()
      ctl.capabilityOpts = {
        runnerGeneration: 1,
        execution: { claim: () => ({ ok: true, token: 7 }), confirm: () => true, release: (t) => releases.push(t) }
      }
      ctl.messages = [{ id: 'history:0', role: 'user', text: '旧内容', createdAt: 0 }]
      ctl.refreshTodos = ctl.maybeGenerateTitle = ctl.reclaimSavedQueue = ctl.persistTurnTiming = async () => {}
      ctl.pushQuestionLog = ctl.pushApprovalLog = () => {}
      ctl.rpc = {
        running: true,
        close: async () => {},
        command: async (type, payload) => {
          if (type === 'compact' && onCompact) await onCompact(ctl)
          return commands?.[type] ? commands[type](payload) : { success: true, data: stateData() }
        }
      }
      return { ctl, pushed, releases }
    }

    {
      const { ctl } = makeCtl()
      ctl.refreshState = ctl.refreshStats = ctl.attachLiveEntryIds = async () => {}
      const image = { type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' }
      const pending = new Map()
      ctl.queue.submit = async (_command, text) => { pending.set('q', text); return { success: true } }
      ctl.queue.editItem = async id => ({ ok: pending.delete(id) })
      ctl.handleEvent({ type: 'agent_start' })
      ctl.handleEvent({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: '当前请求' }, image] } })
      assert.ok((await ctl.sendAdmitted('已撤回请求', [image], 'followUp')).ok)
      assert.ok((await ctl.removeQueued('q')).ok)
      let retry
      ctl.continueAfterVisionRejection = async (_scope, text) => { retry = text; return false }
      ctl.pendingModelError = { text: 'HTTP 400: model does not support image input' }
      ctl.handleEvent({ type: 'agent_settled' })
      ok(retry === '当前请求', `拒图重试只能使用已消费的图片消息，实际：${retry}`)
    }

    {
      const model = { provider: 'fixture', id: 'vision' }
      const counts = []
      const makeSession = sessionId => {
        const { ctl } = makeCtl()
        ctl.state = stateData({ sessionId, model })
        ctl.refreshState = async () => {}
        ctl.queue.submit = async (_cmd, _text, images) => { counts.push(images?.length ?? 0); return { success: true } }
        ctl.send = async () => ({ ok: true })
        return ctl
      }
      const first = makeSession('first')
      const second = makeSession('second')
      const scope = { sessionId: 'first', rpc: first.rpc, generation: 1, version: first.autoContinue.version, runId: first.turn.runId }
      assert.ok(await first.continueAfterVisionRejection(scope, '当前请求', model.provider, model.id))
      const send = ctl => ctl.sendAdmitted('下一条', [{ mimeType: 'image/png', data: 'aGVsbG8=' }])
      await send(first)
      await send(second)
      first.resetSessionScope()
      first.state = stateData({ sessionId: 'third', model })
      await send(first)
      assert.deepEqual(counts, [0, 1, 1], '视觉拒绝记忆仅作用于当前会话，不能串到其他控制器或复用后的新会话')

      const spent = makeSession('spent')
      const late = { sessionId: 'spent', rpc: spent.rpc, generation: 1, version: spent.autoContinue.version, runId: spent.turn.runId }
      spent.autoContinue.consume()
      ok(!(await spent.continueAfterVisionRejection(late, '当前请求', model.provider, model.id)), '本轮续跑已用过时不再自动续跑')
      await send(spent)
      ok(counts.at(-1) === 0, '不能续跑时仍记住端点拒图，下一条只发文字')
    }

    // 1. agent-async-owner: hydrate / refreshState / refreshStats / thinking levels / turn-settled / stop
    {
      const staleHydrates = []
      for (const phase of ['state', 'reclaim', 'history-file']) {
        const gate = deferred(), entered = deferred()
        const pause = async () => { entered.release(); await gate.promise }
        const target = stateData({ sessionId: phase === 'state' ? 's' : 'new' })
        const { ctl } = makeCtl({ commands: { get_state: async () => {
          if (phase === 'state') await pause()
          return { success: true, data: target }
        } } })
        ctl.reclaimSavedQueue = async () => { if (phase === 'reclaim') await pause() }
        ctl.readHistoryOf = async () => {
          if (phase === 'history-file') await pause()
          return { messages: [{ id: 'stale', role: 'user', text: '过期内容' }] }
        }
        const result = ctl.hydrate(phase === 'state' ? { sessionId: 's' } : undefined)
        await entered.promise
        const next = stateData({ sessionId: phase === 'history-file' ? 'new' : 'other', sessionFile: join(root, 'next.jsonl') })
        ctl.state = next
        gate.release()
        const refreshed = await result
        if (refreshed.ok || !refreshed.changed || ctl.state !== next || ctl.messages[0]?.text !== '旧内容') staleHydrates.push(phase)
      }
      assert.deepEqual(staleHydrates, [], 'hydrate 等待期间会话变化不覆盖')
      const g1 = deferred()
      const { ctl, pushed } = makeCtl({ commands: { get_state: async () => { await g1.promise; return { success: true, data: stateData({ sessionName: '新名字' }) } } } })
      ctl.readHistoryOf = async () => { throw new Error('不应读取历史') }
      const p1 = ctl.hydrate(); ctl.capabilityOpts.runnerGeneration = 2; g1.release()
      const r1 = await p1
      ok(r1.ok === false && r1.changed && !ctl.state.sessionName && channels(pushed, 'state').length === 0 && ctl.messages[0]?.text === '旧内容' && channels(pushed, 'sync').length + channels(pushed, 'sync-delta').length === 0, 'hydrate get_state 代次变化后丢弃旧响应')

      const g2 = deferred()
      const c2 = makeCtl({ commands: { get_state: async () => { await g2.promise; return { success: true, data: stateData({ sessionName: '旧 rpc' }) } } } })
      const p2 = c2.ctl.hydrate({ sessionId: 's', sessionFile: file })
      c2.ctl.rpc = { running: true, command: async () => ({ success: true, data: stateData() }) }; g2.release()
      ok((await p2).ok === false && !c2.ctl.state.sessionName && channels(c2.pushed, 'state').length === 0, 'hydrate rpc 替换后丢弃旧响应')

      const g3 = deferred()
      const c3 = makeCtl({ commands: { get_messages: async () => { await g3.promise; return { success: true, data: { messages: [{ role: 'user', content: '旧', timestamp: 1 }] } } } } })
      c3.ctl.readHistoryOf = async () => null
      const p3 = c3.ctl.hydrate(); await new Promise((r) => setImmediate(r)); c3.ctl.capabilityOpts.runnerGeneration = 2; g3.release()
      const r3 = await p3
      ok(r3.ok === false && r3.changed && c3.ctl.messages[0]?.text === '旧内容' && channels(c3.pushed, 'stats').length === 0, 'hydrate get_messages 代次变化后不写入也不推送')

      const g4 = deferred()
      const c4 = makeCtl()
      c4.ctl.readHistoryOf = async () => { await g4.promise; return { messages: [{ id: 'history:1', role: 'user', text: 'a', createdAt: 1 }], total: 1, truncated: 0, bytes: 1 } }
      const p4 = c4.ctl.hydrate(); await new Promise((r) => setImmediate(r))
      c4.ctl.state = { ...c4.ctl.state, sessionId: 'other', sessionFile: join(root, 'other.jsonl') }; g4.release()
      ok((await p4).ok === false && c4.ctl.messages[0]?.text === '旧内容' && channels(c4.pushed, 'sync').length === 0, 'hydrate 读历史后切走会话不回填')

      const g5 = deferred()
      const c5 = makeCtl({ commands: { get_session_stats: async () => { await g5.promise; return { success: true, data: { tokens: { input: 1, output: 1, total: 2 }, cost: 0 } } } } })
      c5.ctl.readHistoryOf = async () => ({ messages: [{ id: 'history:1', role: 'user', text: '新历史', createdAt: 1 }], total: 1, truncated: 0, bytes: 1 })
      const p5 = c5.ctl.hydrate(); await sleep(20); c5.ctl.capabilityOpts.runnerGeneration = 2; g5.release(); await p5
      ok(channels(c5.pushed, 'stats').length === 0, 'hydrate 统计返回时代次已变不推 stats')

      const c6 = makeCtl()
      c6.ctl.readHistoryOf = async () => ({ messages: [{ id: 'history:1', role: 'user', text: '新历史', createdAt: 1 }], total: 1, truncated: 0, bytes: 1 })
      const r6 = await c6.ctl.hydrate({ sessionId: 's', sessionFile: file })
      ok(r6.ok && c6.ctl.messages[0]?.text === '新历史' && channels(c6.pushed, 'sync').length + channels(c6.pushed, 'sync-delta').length > 0, 'hydrate 归属不变正常提交与推送')
    }
    {
      const outcomes = []
      for (const kind of ['input', 'form', 'approve', 'permission']) {
        const { ctl } = makeCtl()
        const delayed = deferred()
        const logged = []
        ctl.pushQuestionLog = () => logged.push(ctl.state.sessionId)
        ctl.getPermissionMode = () => delayed.promise
        const task = kind === 'approve' || kind === 'permission'
          ? ctl.requestApprovalChoice({ title: 'fixture', options: ['Allow', 'Deny'], placeholder: '', message: 'approve?', timeout: 5000, ...(kind === 'permission' ? { autoAccept: 'Allow' } : {}) })
          : ctl.runQuestionCommand({ question: 'fixture', ...(kind === 'form' ? { fields: [{ name: 'note', label: 'Note', kind: 'text' }] } : {}) })
        if (kind !== 'permission') {
          const req = ctl.pendingUiRequests()[0]
          assert.ok(req)
          void ctl.respondUiResult({ id: req.id, value: kind === 'form' ? '{"note":"sample"}' : 'Allow' })
        }
        ctl.state = stateData({ sessionId: 'other' })
        ctl.capabilityOpts.runnerGeneration++
        delayed.release('open')
        const result = await task.catch(error => {
          assert.equal(error.code, 'session_changed')
          return null
        })
        if (kind === 'approve' || kind === 'permission') assert.equal(result?.cancelled, true)
        outcomes.push([kind, logged, result?.value ?? result?.data?.answer ?? null])
      }
      assert.deepEqual(outcomes, ['input', 'form', 'approve', 'permission'].map(kind => [kind, [], null]), '旧问题不得向新会话记日志、交付答案或自动同意')
    }
    {
      const outcomes = []
      for (const mode of ['list', 'running', 'between', 'thinking']) {
        const entered = deferred(), resume = deferred()
        const calls = []
        const models = ['a', 'b', 'c'].map(id => ({ id, provider: 'fixture', name: id }))
        const pause = async () => { entered.release(); await resume.promise }
        const { ctl } = makeCtl({ commands: {
          get_available_models: async () => {
            if (mode === 'list' || mode === 'running') await pause()
            return { success: true, data: { models } }
          },
          cycle_model: async () => {
            calls.push('cycle')
            if (mode === 'between') await pause()
            return { success: true, data: { model: models[1] } }
          },
          set_model: async () => { calls.push('model'); await pause(); return { success: true } },
          set_thinking_level: async () => { calls.push('thinking'); return { success: true } }
        } })
        ctl.agentRunning = mode === 'running' || mode === 'thinking'
        ctl.state.model = models[0]
        ctl.nativeRuntime = { getScopedModels: async () => ({ scopedModels: models.map(m => ({ key: 'fixture/' + m.id, thinkingLevel: 'high' })) }) }
        ctl.refreshStateWithThinkingLevels = ctl.refreshStats = async () => {}
        const change = ctl.cycleModelBack()
        await entered.promise
        ctl.capabilityOpts.runnerGeneration++
        if (mode !== 'between') ctl.state = stateData({ sessionId: 'next', model: models[0] })
        resume.release()
        outcomes.push([(await change).ok, calls])
      }
      assert.deepEqual(outcomes, [[false, []], [false, []], [false, ['cycle']], [false, ['model']]], '切换会话或代次后不继续循环模型或补写思考档')
    }
    {
      for (const mode of ['gen', 'rpc']) {
        const g = deferred()
        const { ctl, pushed } = makeCtl({ commands: { get_state: async () => { await g.promise; return { success: true, data: stateData({ sessionName: '旧' }) } } } })
        const p = ctl.refreshState()
        if (mode === 'gen') ctl.capabilityOpts.runnerGeneration = 2
        else ctl.rpc = { running: true, command: async () => ({ success: true, data: stateData() }) }
        g.release(); await p
        ok(!ctl.state.sessionName && channels(pushed, 'state').length === 0, `refreshState ${mode} 变化后不写不推`)
      }
      const g = deferred()
      const c1 = makeCtl({ commands: { get_session_stats: async () => { await g.promise; return { success: true, data: { tokens: { input: 1, output: 1, total: 2 }, cost: 0 } } } } })
      const p1 = c1.ctl.refreshStats(); c1.ctl.rpc = { running: true, command: async () => ({ success: true, data: {} }) }; g.release()
      ok((await p1) === null && channels(c1.pushed, 'stats').length === 0, 'refreshStats rpc 替换不覆盖')

      const overheadUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
      const c2 = makeCtl({ commands: { get_session_stats: async () => ({ success: true, data: { tokens: { input: 1, output: 1, total: 2 }, cost: 0, overheadUsage } }) } })
      let reads = 0; c2.ctl.sessionEntriesLite = async () => { reads++; return [] }
      const stats = await c2.ctl.refreshStats()
      ok(stats?.overheadUsage === overheadUsage && reads === 0 && channels(c2.pushed, 'stats').length === 1, 'refreshStats 复用内核开销不扫描历史')

      const g2 = deferred(); let calls = 0
      const c3 = makeCtl({ commands: { get_state: async () => { if (++calls === 2) await g2.promise; return { success: true, data: stateData({ sessionName: `第${calls}次` }) } }, get_available_thinking_levels: async () => ({ success: true, data: { levels: ['off'] } }) } })
      const p3 = c3.ctl.refreshStateWithThinkingLevels(); await sleep(20); c3.ctl.capabilityOpts.runnerGeneration = 2; g2.release(); await p3
      ok(!c3.ctl.state.sessionName && channels(c3.pushed, 'state').length === 0, 'refreshStateWithThinkingLevels 二次返回代次变化不写不推')
      const c4 = makeCtl({ commands: { get_state: async () => ({ success: true, data: stateData({ sessionName: '正常' }) }), get_available_thinking_levels: async () => ({ success: true, data: { levels: ['off'] } }) } })
      await c4.ctl.refreshStateWithThinkingLevels()
      ok(c4.ctl.state.sessionName === '正常' && channels(c4.pushed, 'state').length === 1, 'refreshStateWithThinkingLevels 归属不变正常写入')

      const model = { provider: 'fixture', id: 'astra', reasoning: true }
      let resp = { success: false }
      const c5 = makeCtl({ commands: { get_state: async () => ({ success: true, data: stateData({ model }) }), get_available_thinking_levels: async () => resp } })
      c5.ctl.setStateFrom(stateData({ model, thinkingLevel: 'high', availableThinkingLevels: ['off', 'high'] }))
      ok((await c5.ctl.listThinkingLevels()).join() === 'off,high' && c5.ctl.state.thinkingLevelsStatus === 'known' && c5.ctl.state.thinkingLevel === 'high', '思考档位瞬时失败保留已知档位')
      c5.ctl.setStateFrom(stateData({ model, thinkingLevel: 'high', availableThinkingLevels: undefined }))
      ok(c5.ctl.state.availableThinkingLevels.join() === 'off,high', '字段暂缺沿用已知档位')
      resp = { success: true, data: { levels: [] } }; await c5.ctl.listThinkingLevels()
      ok(c5.ctl.state.thinkingLevelsStatus === 'unsupported' && !c5.ctl.state.availableThinkingLevels.length, '明确空列表替换旧档位')
      resp = { success: true, data: { levels: ['old'] } }
      const p5 = c5.ctl.listThinkingLevels(); c5.ctl.capabilityOpts.runnerGeneration++; const before = c5.pushed.length; await p5
      ok(c5.pushed.length === before && !c5.ctl.state.availableThinkingLevels.length, '旧代次思考档位回执不覆盖')
    }
    {
      const host = await createRunsHost({ root: join(root, 'outcomes'), push: () => {} })
      const { ctl, pushed } = makeCtl({ observeRun: host.observerFor({ runnerId: 'r1', generation: 1 }) })
      ctl.refreshState = ctl.refreshStats = ctl.attachLiveEntryIds = async () => {}
      const emit = (type, payload = {}) => ctl.handleEvent({ type, ...payload })
      for (const [terminal, aborted, outcome, phase] of [['completed', false, 'completed', 'done'], ['completed', true, 'failed', 'failed'], ['stopped', false, 'stopped', 'stopped'], ['stopped', true, 'stopped', 'stopped'], ['failed', false, 'failed', 'failed']]) {
        emit('agent_start')
        const taskId = ctl.state.taskId
        await waitFor(() => host.snapshot().runs.find((r) => r.taskId === taskId), 5000, 10)
        if (outcome === 'completed') {
          emit('agent_end', { willRetry: true }); emit('auto_retry_start', { attempt: 1, maxAttempts: 2 }); emit('agent_start')
          emit('compaction_start'); emit('compaction_end')
          host.observeApproval({ id: 'pending', sessionId: 's', title: 'confirm', kind: 'danger' })
          ctl.cancelApprovals = () => host.resolveApproval('pending')
        }
        ctl.turn.terminal = terminal; emit('agent_end', { willRetry: false }); emit('agent_settled', { aborted }); emit('agent_settled', { aborted })
        const events = channels(pushed, 'turn-settled').filter((m) => m.payload.taskId === taskId)
        const remote = remotePushPayload('turn-settled', events[0]?.payload)
        const cur = host.snapshot().runs.find((r) => r.taskId === taskId)
        ok(events.length === 1 && events[0].payload.outcome === outcome && remote.outcome === outcome && cur?.phase.kind === phase, `终态 ${terminal}/${aborted} 桌面/远程/后台一致`)
      }
      await host.dispose()

      const signals = []
      const c1 = makeCtl({ observeRun: (ctx, signal) => signals.push({ ctx, signal }) })
      c1.ctl.agentRunning = false; await c1.ctl.stop()
      const stopped = signals.filter((s) => s.signal.type === 'stopped')
      ok(stopped.length === 1 && stopped[0].signal.by === 'host' && stopped[0].ctx.sessionId === 's', 'stop 补发 host stopped 信号')

      const runHost = await createRunsHost({ root: join(root, 'runs'), push: () => {}, newRunId: () => 'run-owner-1' })
      const c2 = makeCtl({ observeRun: runHost.observerFor({ generation: 1 }) })
      c2.ctl.agentRunning = false
      runHost.observerFor({ generation: 1 })({ sessionId: 's' }, { type: 'agent-start' })
      await waitFor(() => runHost.snapshot().runs.length > 0, 5000, 10)
      await c2.ctl.stop()
      ok(runHost.snapshot().runs.every((r) => ['done', 'stopped', 'failed'].includes(r.phase.kind)), 'stop 后无非终态 run')
      await runHost.dispose()
    }

    {
      const waits = new Map()
      const quotaResume = { exhausted: (id, provider) => waits.set(id, provider), cancel: id => waits.delete(id) }
      let active = 'A', moves = 0
      const sent = []
      const make = () => {
        const { ctl, pushed } = makeCtl({ quotaResume, activeAccountKey: async () => active })
        ctl.refreshState = ctl.refreshStats = ctl.attachLiveEntryIds = async () => {}
        ctl.state.model = { provider: 'openai-codex', id: 'quota' }
        ctl.send = async () => { sent.push(active); return { ok: true } }
        ctl.switchSpareAccount = async (provider, opts) => {
          const cards = ['A', 'B'].map(key => ({ provider, source: 'yan', switchable: true, active: key === active,
            key, status: 'ok', windows: [{ used: key === 'A' ? 99 : 30, total: 100 }] }))
          const selected = pickSpareAccount(cards, provider, new Set(), opts?.quotaExhausted ? opts.failedKey : undefined)
          if (!selected) return null
          if (!selected.active) moves++
          active = selected.key
          return { key: active, label: active, switched: !selected.active }
        }
        ctl.handleEvent({ type: 'agent_start' })
        ctl.handleEvent({ type: 'turn_start' })
        return { ctl, pushed }
      }
      const exhaust = async ({ ctl }) => {
        const text = 'usage limit has been reached'
        ctl.pendingModelError = { text, retried: false, failedAccount: ctl.failedAccountOf(text) }
        ctl.handleEvent({ type: 'agent_settled' })
        await ctl.loopGuard.continueTask
      }
      const first = make(), second = make()
      await exhaust(first)
      await exhaust(second)
      ok(sent.join() === 'B,B' && moves === 1, '额度滞后 99%：两个请求同在 A 撞限，只切一次，第二个直接沿用 B')
      ok(waits.size === 0, '换号成功不登记等待')
      const last = make()
      last.ctl.state.sessionId = 'background'
      last.ctl.switchSpareAccount = async (_, opts) => opts?.quotaExhausted && opts.failedKey === 'B' ? null : { label: 'B', switched: false }
      await exhaust(last)
      ok(sent.length === 2 && channels(last.pushed, 'quota-wait').some(e => !e.payload.cancel), '无可用账号进入等待，不消耗自动续跑次数')
      ok(waits.get('background') === 'openai-codex', '后台会话无错误卡也向主进程登记等待')
      for (const { ctl } of [first, second, last]) await ctl.stop()
    }

    for (const action of ['send', 'abort', 'steer', 'followUp', 'cancel']) {
      const gate = deferred(), entered = deferred(), prompts = []
      let waiting = true
      const quotaResume = { cancel: id => { if (id === 's') waiting = false } }
      const { ctl } = makeCtl({ quotaResume, commands: { prompt: payload => {
        prompts.push(payload.message)
        return { success: true, data: { disposition: 'started' } }
      } } })
      ctl.refreshState = ctl.refreshStats = async () => {}
      ctl.terminalNotices.flushHeld = async () => { entered.release(); await gate.promise }
      const pending = ctl.send('quota', undefined, undefined, undefined, 1, undefined, () => waiting)
      await entered.promise
      const manual = action === 'cancel' ? quotaResume.cancel('s') : action === 'abort' ? ctl.abort(1) : ctl[action]('new')
      gate.release()
      const [result] = await Promise.all([pending, manual])
      ok(!result.ok && !prompts.includes('quota'), '续跑入队前 ' + action + ' 取消旧投递')
      await ctl.stop()
    }

    {
      const a = 'openai-codex-1-' + '1'.repeat(24), b = 'openai-codex-2-' + '2'.repeat(24)
      const switching = deferred(), switched = deferred(), entered = deferred(), release = deferred()
      const prompts = [], waits = new Map([['s', a]])
      const quotaResume = { cancel: id => waits.delete(id), exhausted: (id, provider) => waits.set(id, provider) }
      const { ctl } = makeCtl({ quotaResume, commands: { prompt: payload => {
        prompts.push(payload.message)
        return { success: true, data: { disposition: 'started' } }
      } } })
      ctl.refreshState = ctl.refreshStats = ctl.attachLiveEntryIds = async () => {}
      ctl.state.model = { provider: a, id: 'quota' }
      ctl.switchSpareAccount = async () => { switching.resolve(); await switched.promise; return { slot: b, switched: true, label: 'B' } }
      ctl.handleEvent({ type: 'agent_start' })
      ctl.pendingModelError = { text: 'usage limit has been reached', retried: false }
      ctl.handleEvent({ type: 'agent_settled' })
      const continuation = ctl.loopGuard.continueTask
      await switching.promise
      ctl.terminalNotices.flushHeld = async () => { entered.resolve(); await release.promise }
      const timer = ctl.send('timer', undefined, undefined, undefined, 1, undefined, () => waits.get('s') === a)
      await entered.promise
      const user = ctl.send('user')
      switched.resolve(); release.resolve()
      await Promise.all([continuation, timer, user])
      ok(prompts.join() === 'user' && !waits.size && ctl.state.model.provider === a, '定时续跑、编号账号切换和用户发送竞争，只提交用户消息')
      await ctl.stop()
    }

    for (const duringSwitch of ['重复结算', '切会话', '手动发送']) {
      const switched = deferred(), switching = deferred()
      const prompts = []
      const { ctl, pushed } = makeCtl({ commands: { prompt: payload => {
        prompts.push({ session: ctl.state.sessionId, ...payload })
        return { success: true, data: { disposition: 'started' } }
      } } })
      ctl.refreshState = ctl.refreshStats = ctl.attachLiveEntryIds = async () => {}
      ctl.state.model = { provider: 'fixture', id: 'quota' }
      let switches = 0
      ctl.switchSpareAccount = async provider => {
        switches++
        switching.resolve(provider)
        return switched.promise
      }
      const exhaust = () => {
        ctl.handleEvent({ type: 'agent_start' })
        ctl.pendingModelError = { text: "You've used all 100 free requests for today", retried: false }
        ctl.handleEvent({ type: 'agent_settled' })
        return ctl.loopGuard.continueTask
      }
      const first = exhaust()
      assert.ok(first)
      assert.equal(await Promise.race([switching.promise, first]), 'fixture')
      if (duringSwitch === '切会话') ctl.state = stateData({ sessionId: 'next', sessionFile: join(root, 'next.jsonl') })
      if (duringSwitch === '手动发送') assert.ok((await ctl.send('接手')).ok)
      if (duringSwitch === '重复结算') ctl.handleEvent({ type: 'agent_settled' })
      switched.resolve({ key: 'fixture:spare', label: 'spare', switched: true })
      await first
      if (duringSwitch === '重复结算') {
        await exhaust()
        ok(switches === 1 && prompts.length === 1 && prompts[0].automated && prompts[0].session === 's' &&
          channels(pushed, 'turn-settled').length === 1, '切号中重复结算、续跑后再次耗尽，仍只续跑一次并最终结算')
      } else {
        const expected = duringSwitch === '手动发送' ? ['接手'] : []
        assert.deepEqual(prompts.map(p => p.message), expected)
        ok(!channels(pushed, 'quota-wait').length && !channels(pushed, 'notify').length, `切号期间${duringSwitch}：过期结果不发续跑请求，也不打扰新任务`)
      }
      await ctl.stop()
    }

    {
      const aborting = deferred(), ack = deferred()
      const { ctl, pushed } = makeCtl({ commands: { abort: () => { aborting.resolve(); return ack.promise } } })
      ctl.refreshState = ctl.refreshStats = ctl.attachLiveEntryIds = async () => {}
      ctl.handleEvent({ type: 'agent_start' })
      const taskId = ctl.state.taskId
      const stopping = ctl.abort(1, taskId)
      await aborting.promise
      ctl.handleEvent({ type: 'agent_end', willRetry: false })
      ctl.handleEvent({ type: 'agent_settled', aborted: false })
      const blocked = await ctl.send('回执前')
      ack.resolve({ success: true })
      const result = await stopping
      const settled = channels(pushed, 'turn-settled')
      ok(!blocked.ok && !result.error && settled.length === 1 && settled[0].payload.taskId === taskId &&
        settled[0].payload.outcome === 'stopped' && (await ctl.send('回执后')).ok,
        '停止与自然完成交错：仅结算一次停止，收到停止回执后才能发下一条')
      await ctl.stop()
    }

    // 2. agent-compact-admission
    {
      const armed = (c) => c.executionAdmissionTimer !== undefined
      const disarm = (c) => { if (c.executionAdmissionTimer) clearTimeout(c.executionAdmissionTimer) }
      const mkCompact = (onCompact) => {
        const res = makeCtl({ onCompact })
        res.ctl.refreshState = res.ctl.refreshStats = res.ctl.hydrate = async () => {}
        return res
      }
      const c1 = mkCompact(async (c) => {
        c.handleEvent({ type: 'compaction_start', reason: 'manual' })
        c.state = { ...c.state, isCompacting: true }
        c.handleEvent({ type: 'compaction_end', reason: 'manual', aborted: false, willRetry: false, result: { summary: 'x' } })
      })
      ok((await c1.ctl.compact()).ok && !c1.ctl.state.isCompacting && armed(c1.ctl), '手动压缩结束后安排释放执行占位')
      disarm(c1.ctl)

      const c2 = mkCompact()
      c2.ctl.executionAdmissionToken = 7; c2.ctl.agentRunning = true; c2.ctl.state = { ...c2.ctl.state, isAgentRunning: true, isCompacting: true }
      c2.ctl.handleEvent({ type: 'compaction_start', reason: 'threshold' }); c2.ctl.setAgentRunning(false)
      ok(c2.ctl.executionAdmissionToken === 7 && !armed(c2.ctl), '压缩中回合结束暂不释放')
      c2.ctl.handleEvent({ type: 'compaction_end', reason: 'threshold', aborted: false, willRetry: false, result: { summary: 'x' } })
      ok(armed(c2.ctl), '自动压缩结束后补释放'); disarm(c2.ctl)

      const c3 = mkCompact()
      c3.ctl.executionAdmissionToken = 7
      c3.ctl.handleEvent({ type: 'compaction_start', reason: 'overflow' })
      c3.ctl.handleEvent({ type: 'compaction_end', reason: 'overflow', aborted: false, willRetry: true, result: { summary: 'x' } })
      ok(!armed(c3.ctl) && c3.releases.length === 0 && c3.ctl.executionAdmissionToken === 7, 'willRetry 时保留执行占位')

      const c4 = mkCompact()
      c4.ctl.executionAdmissionToken = 7; c4.ctl.setAgentRunning(true); c4.ctl.agentRunning = false; c4.ctl.settleExecutionAdmission()
      ok(c4.releases.length === 1 && c4.ctl.executionAdmissionToken === undefined && !armed(c4.ctl), '已运行且结束立即释放占位')

      const c5 = mkCompact()
      c5.ctl.executionAdmissionToken = 7; c5.ctl.settleExecutionAdmission()
      ok(c5.releases.length === 0 && armed(c5.ctl), '尚未运行保留宽限释放'); disarm(c5.ctl)
    }

    {
      const { ctl } = makeCtl()
      ctl.refreshState = ctl.refreshStats = ctl.attachLiveEntryIds = async () => {}
      const entered = deferred(), release = deferred()
      ctl.readHistoryOf = async () => {
        entered.release()
        await release.promise
        return { messages: [{ id: 'stale', role: 'user', text: '旧历史' }] }
      }
      const loading = ctl.hydrate({ sessionId: 's', sessionFile: file })
      await entered.promise
      ctl.handleEvent({ type: 'agent_start' })
      const message = { role: 'assistant', content: [{ type: 'text', text: '实时末条' }], timestamp: Date.now(), stopReason: 'stop' }
      ctl.handleEvent({ type: 'message_start', message })
      ctl.handleEvent({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '实时末条' } })
      ctl.handleEvent({ type: 'message_end', message })
      ctl.handleEvent({ type: 'agent_end', willRetry: false })
      ctl.handleEvent({ type: 'agent_settled' })
      assert.equal(ctl.messages.at(-1)?.text, '实时末条')
      release.release()
      await loading
      assert.equal(ctl.messages.at(-1)?.text, '实时末条', '回合已结束也不能把读取前的旧历史盖到实时消息上')
      assert.equal(ctl.hydrateDeferred, null)
    }
    // 3. agent-hydrate-live (live event deferral + sessionSpeed fastMode env sync)
    {
      const { ctl } = makeCtl()
      ctl.refreshState = ctl.refreshStats = async () => {}
      const gate = deferred(); let reads = 0, loads = 0
      ctl.readHistoryOf = async () => { if (++reads === 1) await gate.promise; return { messages: [], total: 0, truncated: 0, bytes: 0 } }
      const origLoad = ctl.items.load.bind(ctl.items)
      ctl.items.load = (msgs) => { loads++; origLoad(msgs) }
      ctl.agentRunning = true
      const pending = ctl.hydrate({ sessionId: 's', sessionFile: ctl.state.sessionFile })
      ctl.handleEvent({ type: 'tool_execution_end', toolCallId: 'x', toolName: 'bash', result: { content: [] } })
      gate.release(); await pending
      ok(loads === 0 && ctl.hydrateDeferred !== null, '读取期间有实时事件则延后刷新')
      ctl.setAgentRunning(false); await ctl.hydrate(ctl.hydrateDeferred)
      ok(loads > 0, '回合结束后补做历史刷新')

      const c2 = makeCtl(), modes = []
      c2.ctl.refreshState = c2.ctl.refreshStats = async () => {}
      c2.ctl.rpc.launchOptions = { env: { PI_PROVIDER_FAST_MODE: '0' } }
      c2.ctl.readHistoryOf = async () => ({ messages: [], total: 0, truncated: 0, bytes: 0 })
      for (const sid of ['fast', 'new', 'fast']) {
        c2.ctl.rpc.command = async (cmd, args) => {
          if (cmd === 'set_runtime_config') modes.push(args.provider.fastMode)
          return { success: true, data: { sessionId: sid, sessionFile: join(root, `${sid}.jsonl`) } }
        }
        await c2.ctl.hydrate({ sessionId: sid })
        assert.equal(c2.ctl.rpc.launchOptions.env.PI_PROVIDER_FAST_MODE, sid === 'fast' ? '1' : '0')
      }
      ok(modes.join() === 'true,false,true', 'hydrate 随会话恢复 fastMode 子进程环境与运行时配置')
    }

    // 4. agent-request-account (account attribution + auth blip retry)
    {
      const REFRESH_FAILED = 'OAuth refresh failed for anthropic: invalid_grant'
      const mkAcct = (active, provider = 'anthropic') => {
        const ctl = new AgentController({ push: () => {}, cwd: process.cwd(), activeAccountKey: async (p) => (active.key === undefined ? undefined : `${p}:${active.key}`) })
        ctl.state = { sessionId: 'session-account', sessionFile: join(root, 'sessions', 'account.jsonl'), cwd: process.cwd(), model: { provider, id: 'm' } }
        return ctl
      }
      const active = { key: 'X' }, ctl = mkAcct(active)
      ctl.handleEvent({ type: 'turn_start' }); active.key = 'Y'
      ok((await ctl.failedAccountOf(REFRESH_FAILED)) === 'anthropic:X', '出错账号归属发请求时的账号')
      ctl.handleEvent({ type: 'turn_start' })
      ok((await ctl.failedAccountOf(REFRESH_FAILED)) === 'anthropic:Y', '下次请求更新记录账号')
      const c2 = mkAcct({ key: 'X' })
      ok(c2.failedAccountOf(REFRESH_FAILED) === undefined, '无 turn_start 记录不顶替')
      const c3 = mkAcct({ key: undefined }); c3.handleEvent({ type: 'turn_start' })
      ok((await c3.failedAccountOf(REFRESH_FAILED)) === undefined, '匹配不到账号不标记')
      const c4 = mkAcct({ key: 'X' }); c4.handleEvent({ type: 'turn_start' })
      ok(c4.failedAccountOf('503 Service Unavailable') === undefined, '非刷新失败错误不标记')
      c4.state.model = { provider: 'openai-codex', id: 'm' }
      ok(c4.failedAccountOf('OAuth refresh failed for openai-codex: invalid_grant') === undefined, '跨服务商不借用旧记录')
      const failing = new AgentController({ push: () => {}, cwd: process.cwd(), activeAccountKey: async () => { throw new Error('broken') } })
      failing.state = { sessionId: 's', model: { provider: 'anthropic', id: 'm' } }; failing.handleEvent({ type: 'turn_start' })
      const bare = new AgentController({ push: () => {}, cwd: process.cwd() })
      bare.state = { sessionId: 's', model: { provider: 'anthropic', id: 'm' } }; bare.handleEvent({ type: 'turn_start' })
      ok((await failing.failedAccountOf(REFRESH_FAILED)) === undefined && bare.failedAccountOf(REFRESH_FAILED) === undefined, '账号查询异常或缺失时不报错')

      await writeFile(join(piDir, 'auth.json'), JSON.stringify({ anthropic: { type: 'oauth', access: 'a', refresh: 'r', expires: 1 } }))
      const runBlip = async (refreshFailed, account, failedKey = 'anthropic:X') => {
        const c = mkAcct({ key: 'X' }); let continued = 0
        c.switchSpareAccount = async () => account; c.canAutoContinue = () => true
        c.continueAfterModelError = async () => { continued++; return true }
        const realST = globalThis.setTimeout
        globalThis.setTimeout = (fn, _ms, ...a) => realST(fn, 0, ...a)
        try { return { resumed: await c.continueAfterAuthBlip({ sessionId: 'session-account' }, 'anthropic', refreshFailed, Promise.resolve(failedKey)), continued } }
        finally { globalThis.setTimeout = realST }
      }
      const [none, unk, sw, rec, blip] = [
        await runBlip(true, null),
        await runBlip(true, null, undefined),
        await runBlip(true, { key: 'anthropic:Y', label: 'Y', switched: true }),
        await runBlip(true, { key: 'anthropic:Y', label: 'Y', switched: false }),
        await runBlip(false, null)
      ]
      ok(!none.resumed && !none.continued && !unk.resumed && !unk.continued && sw.resumed && sw.continued === 1 && rec.resumed && rec.continued === 1 && blip.resumed && blip.continued === 1, '刷新失败仅在有备用账号时续跑，普通 401 闪断照常续跑')
    }
  })
})
