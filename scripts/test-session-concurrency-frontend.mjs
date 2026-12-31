import './lib/test-isolate.mjs'
import { installStoreGlobals, rendererStoreBundle, sessionSnapshot, sessionStoreState, storeWindow, sessionStatePayload as statePayload, RENDERER_DEFINES } from './lib/session-test-fixtures.mjs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { bundleTest } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const settle = async () => {
  for (let i = 0; i < 6; i += 1) await sleep(0)
}

const flushPatches = async () => {
  await sleep(20)
  await settle()
}

export async function runSessionConcurrencyFrontendTests(ok) {
  const section = (name) => console.log(`\n## ${name}`)

  const restoreGlobals = installStoreGlobals({ documentElement: null })

  const calls = []
  const host = {
    sessions: [],
    newSessionDelay: 0,
    newSessionResult: { ok: true, id: 'r-new', runId: 'r-new', sessionId: 'sess-new', generation: 1 },
    peekDelays: new Map(),
    peekResults: new Map(),
    selectDelays: new Map(),
    selectDeferred: true,
    sessionIdFor: { A: 'sess-a', B: 'sess-b' },
    runnerStatuses: []
  }

  const defaultPeek = (path) => ({
    messages: [{ id: `msg-${path}`, role: 'user', text: path, timestamp: 1 }],
    sessionId: host.sessionIdFor[path] ?? path,
    truncated: 0,
    total: 1
  })

  const yan = new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (prop === 'peekSession') {
          return async (path) => {
            calls.push(`peek:${path}`)
            await sleep(host.peekDelays.get(path) ?? 0)
            return host.peekResults.get(path) ?? defaultPeek(path)
          }
        }
        if (prop === 'selectSession') {
          return async (target) => {
            calls.push(`select:${target.sessionFile ?? target.sessionId}`)
            await sleep(host.selectDelays.get(target.sessionId) ?? 0)
            if (host.selectDeferred) return { ok: true, deferred: true, sessionId: target.sessionId }
            return { ok: true, runId: `run-${target.sessionId}`, sessionId: target.sessionId }
          }
        }
        if (prop === 'newSession') {
          return async (target) => {
            calls.push(`new:${target?.scope ?? ''}`)
            if (host.creating) await host.creating.promise
            else await sleep(host.newSessionDelay)
            return { ...host.newSessionResult }
          }
        }
        if (prop === 'queueEdit') return async (op, owner) => {
          calls.push(`${op.op}:${owner.sessionId}`)
          return { ok: true }
        }
        if (prop === 'listSessions') return async () => host.sessions
        if (prop === 'runnerStatuses') return async () => host.runnerStatuses
        if (prop === 'listModels' || prop === 'listThinkingLevels' || prop === 'listCommands') return async () => []
        if (prop === 'getGoal') return async () => ({ goal: null })
        if (prop === 'stopRunner' || prop === 'abort' || prop === 'abortSession' || prop === 'stop') {
          return async (...args) => {
            calls.push(`${String(prop)}:${JSON.stringify(args)}`)
            return { ok: true }
          }
        }
        return async () => undefined
      }
    }
  )
  globalThis.window = storeWindow(yan)

  const temp = await mkdtemp(join(tmpdir(), 'yan-session-concurrency-'))
  const bundle = rendererStoreBundle(temp, {})

  try {
    const routing = await bundle('src/renderer/src/state/push-routing.ts', 'push-routing.mjs')
    const { useStore, mergePeekedHistory } = await bundle('src/renderer/src/state/store.ts', 'store.mjs', RENDERER_DEFINES)

    section('push-routing：谁的帧能改当前视图')
    {
      const runtimeA = { sessionId: 'sess-a', runId: 'r1', projectId: 'p', generation: 3 }
      const runtimeB = { sessionId: 'sess-b', runId: 'r2', projectId: 'p', generation: 1 }
      const frame = (runtime, ch = 'state') => ({
        ch,
        runtime,
        payload:
          ch === 'state'
            ? { sessionId: runtime.sessionId, isAgentRunning: true }
            : { id: 'x', role: 'assistant', text: 'x' }
      })
      const base = {
        runners: [
          { id: 'r1', runId: 'r1', sessionId: 'sess-a', generation: 3, isActive: false },
          { id: 'r2', runId: 'r2', sessionId: 'sess-b', generation: 1, isActive: true }
        ],
        activeRunnerId: 'r2',
        sessionRuntimes: {},
        peekedSessionId: 'sess-a',
        peekedPath: 'A',
        session: { sessionId: 'sess-a' },
        visibleSessionIds: []
      }

      const viewed = routing.routePush(base, frame(runtimeA))
      ok(
        viewed.project === true && !!viewed.patch?.sessionRuntimes?.['sess-a'],
        '正在看的后台会话（active 是另一个实例）的实时帧仍然投影，并写缓存',
        JSON.stringify(viewed)
      )

      const other = routing.routePush(base, frame(runtimeB))
      ok(
        other.project === false && !!other.patch?.sessionRuntimes?.['sess-b'],
        '别的会话的帧只进缓存，不改当前视图',
        JSON.stringify(other)
      )

      const pendingPath = routing.routePush(
        { ...base, peekedSessionId: null, session: null },
        frame(runtimeA)
      )
      ok(
        pendingPath.project === false && !!pendingPath.patch?.sessionRuntimes?.['sess-a'],
        '只有路径、身份还没落定时不投影任何带身份的帧（先缓存）',
        JSON.stringify(pendingPath)
      )

      const stale = routing.routePush(base, frame({ ...runtimeA, generation: 2 }))
      ok(stale.project === false && stale.patch === null, '比当前实例更旧的代次直接丢弃')

      const reused = routing.routePush(
        { ...base, peekedSessionId: 'sess-b', session: { sessionId: 'sess-b' } },
        frame(runtimeA)
      )
      ok(reused.project === false, '实例被复用到别的新会话时，旧会话迟到的帧不投影')
    }

    const EMPTY_QUEUE = { steering: [], followUp: [] }
    const msg = (id, text = id) => ({ id, role: 'assistant', text, timestamp: 1 })
    const snapshot = (sessionId, options) => sessionSnapshot(sessionId, { queue: EMPTY_QUEUE, ...options })

    const sessionA = { path: 'A', id: 'sess-a', cwd: 'C:/proj', scope: 'global', title: 'A' }
    const sessionB = { path: 'B', id: 'sess-b', cwd: 'C:/proj', scope: 'global', title: 'B' }

    function resetView(overrides = {}) {
      host.sessions = [sessionA, sessionB]
      host.peekDelays.clear()
      host.peekResults.clear()
      host.selectDelays.clear()
      host.selectDeferred = true
      host.newSessionDelay = 0
      host.runnerStatuses = []
      calls.length = 0
      useStore.setState(sessionStoreState([sessionA, sessionB], EMPTY_QUEUE, overrides))
    }

    section('同一帧交错流：按会话合并，不随增量次数复制历史')
    {
      const a = { sessionId: 'sess-a', runId: 'r1', generation: 2 }
      const b = { sessionId: 'sess-b', runId: 'r2', generation: 1 }
      let copies = 0
      class History extends Array {
        slice(...args) { copies++; return super.slice(...args) }
      }
      const history = () => History.from([...Array.from({ length: 1000 }, (_, i) => msg(`h${i}`)), msg('tail', '')])
      const messages = history()
      resetView({
        session: statePayload(a.sessionId, true, 'A'), activeRunnerId: a.runId, messages,
        sessionRuntimes: {
          'sess-a': snapshot(a.sessionId, { ...a, messages }),
          'sess-b': snapshot(b.sessionId, { ...b, messages: history() })
        }
      })
      const push = useStore.getState().applyPush
      const send = (runtime, patch) => push({ ch: 'msg-update', runtime, payload: { id: 'tail', patch } })
      const raf = globalThis.requestAnimationFrame
      globalThis.requestAnimationFrame = () => 0
      try {
        for (let i = 0; i < 200; i++) {
          send(a, { textDelta: '甲' })
          send(b, i === 99 ? { text: '重置' } : { textDelta: '乙' })
        }
        push({ ch: 'log', payload: { level: 'info', text: 'flush' } })
        const view = useStore.getState()
        ok(view.messages.at(-1).text === '甲'.repeat(200) && view.sessionRuntimes['sess-a'].messages.at(-1).text === view.messages.at(-1).text, '当前视图和缓存都仅追加本会话文本')
        ok(view.sessionRuntimes['sess-b'].messages.at(-1).text === '重置' + '乙'.repeat(100), '后台同名消息的全量覆盖与后续增量顺序正确')
        ok(copies <= 2, `400 次交错增量最多复制 2 次历史数组，实测 ${copies} 次`)
        ok(view.messages === view.sessionRuntimes['sess-a'].messages && messages.at(-1).text === '', '同源历史只投影一次，不改写旧快照')
        push({ ch: 'msg-add', runtime: a, payload: msg('tool-msg', '') })
        push({ ch: 'tool', runtime: a, payload: { msgId: 'tool-msg', call: { id: 'tool', name: 'bash', output: 'first' } } })
        const afterTool = useStore.getState()
        ok(afterTool.messages === afterTool.sessionRuntimes['sess-a'].messages && afterTool.messages.at(-1).toolCalls[0].output === 'first', '追加助手消息与工具输出后仍复用同源历史')
        useStore.setState({ messages: [msg('tail', '独立视图')] })
        send(a, { textDelta: '!' })
        push({ ch: 'log', payload: { text: 'flush' } })
        const separate = useStore.getState()
        ok(separate.messages[0].text === '独立视图!' && separate.sessionRuntimes['sess-a'].messages.at(-2).text === '甲'.repeat(200) + '!', '不同来源的视图和历史不能互相覆盖')
      } finally {
        globalThis.requestAnimationFrame = raf
      }
    }

    section('运行 A → 新建 B：旧身份/旧状态必须一起清掉')
    {
      resetView({
        session: { sessionId: 'sess-a', sessionFile: 'A', cwd: 'C:/proj', isAgentRunning: true, isStreaming: true },
        messages: [msg('a1')],
        activeRunnerId: 'r1',
        runners: [{ id: 'r1', runId: 'r1', sessionId: 'sess-a', generation: 2, isActive: true }],
        sessionRuntimes: {
          'sess-a': snapshot('sess-a', {
            runId: 'r1',
            generation: 2,
            session: { sessionId: 'sess-a', sessionFile: 'A', cwd: 'C:/proj', isAgentRunning: true, isStreaming: true },
            messages: [msg('a1')]
          })
        }
      })
      host.newSessionResult = { ok: true, id: 'r2', runId: 'r2' }

      const made = await useStore.getState().newSession({ cwd: 'C:/proj' })
      await settle()
      const after = useStore.getState()
      ok(made.ok === true && made.runId === 'r2', '新建返回新实例身份')
      ok(after.session === null, '新建后清空上一条会话的状态（不再显示「生成中」）', JSON.stringify(after.session))
      ok(after.peekedSessionId === null && after.peekedPath === null, '新建后清空旧视图身份（不再挡新会话推送）')
      ok(after.messages.length === 0, '新建后消息清空')
      ok(after.activeRunnerId === 'r2', '新建后对齐新实例 id', after.activeRunnerId)

      useStore.getState().applyPush({
        ch: 'state',
        runtime: { sessionId: 'sess-b', runId: 'r2', generation: 1 },
        payload: statePayload('sess-b', false, 'B')
      })
      const b = useStore.getState()
      ok(b.session?.sessionId === 'sess-b' && b.session?.isAgentRunning === false, '新会话状态能投影，不再被旧身份挡掉', JSON.stringify(b.session))

      useStore.getState().applyPush({
        ch: 'msg-add',
        runtime: { sessionId: 'sess-a', runId: 'r1', generation: 2 },
        payload: msg('a-late')
      })
      const late = useStore.getState()
      ok(!late.messages.some((m) => m.id === 'a-late'), '旧会话迟到帧不覆盖新会话视图')
      ok(
        (late.sessionRuntimes['sess-a']?.messages ?? []).some((m) => m.id === 'a-late'),
        '旧会话迟到帧继续进各自缓存'
      )
    }

    section('原生命令不能在等待激活后重新认领前台会话')
    {
      resetView({ sessionRuntimes: {
        'sess-a': snapshot('sess-a', { session: statePayload('sess-a', false, 'A') }),
        'sess-b': snapshot('sess-b', { session: statePayload('sess-b', false, 'B') })
      } })
      const selected = Promise.withResolvers(), release = Promise.withResolvers()
      const requests = []
      const previous = window.yan
      window.yan = {
        peekSession: async path => defaultPeek(path),
        selectSession: async ({ sessionId }) => {
          if (sessionId === 'sess-a') { selected.resolve(); await release.promise }
          return { ok: true, sessionId, runId: `run-${sessionId}` }
        },
        nativeSession: async request => { requests.push([request.action, request.expectedSessionId]); return { ok: true } },
        runnerStatuses: async () => [], listSessions: async () => host.sessions,
        listCommands: async () => [], listThinkingLevels: async () => [], listModels: async () => []
      }
      try {
        const state = useStore.getState()
        const opening = state.switchSession('A')
        await Promise.race([selected.promise, opening])
        ok(useStore.getState().session?.sessionId === 'sess-a', '已投影 A，激活尚未返回')
        const pending = state.nativeSession('reload')
        await state.switchSession('B')
        release.resolve()
        await Promise.all([opening, pending])
        ok(useStore.getState().session?.sessionId === 'sess-b', '用户已切到 B')
        ok(requests.length === 0, 'A 的 /reload 不能重载 B 的运行环境', JSON.stringify(requests))
      } finally { window.yan = previous }
    }

    section('新建响应前已收到新会话 state/sync：响应不能清掉')
    {
      resetView({
        session: { sessionId: 'sess-a', sessionFile: 'A', cwd: 'C:/proj', isAgentRunning: true, isStreaming: true },
        messages: [msg('a1')],
        activeRunnerId: 'r1',
        runners: [{ id: 'r1', runId: 'r1', sessionId: 'sess-a', generation: 2, isActive: true }],
        sessionRuntimes: {
          'sess-a': snapshot('sess-a', {
            runId: 'r1',
            generation: 2,
            session: { sessionId: 'sess-a', sessionFile: 'A', cwd: 'C:/proj', isAgentRunning: true, isStreaming: true },
            messages: [msg('a1')]
          })
        }
      })
      host.newSessionResult = { ok: true, id: 'r2', runId: 'r2', sessionId: 'sess-b', generation: 1 }
      host.newSessionDelay = 60

      const created = useStore.getState().newSession({ cwd: 'C:/proj' })
      await sleep(10)
      useStore.getState().applyPush({
        ch: 'state',
        runtime: { sessionId: 'sess-b', runId: 'r2', generation: 1 },
        payload: statePayload('sess-b', true, 'B')
      })
      useStore.getState().applyPush({
        ch: 'sync',
        runtime: { sessionId: 'sess-b', runId: 'r2', generation: 1 },
        payload: [msg('b-live')]
      })
      const made = await created
      await settle()
      const view = useStore.getState()
      ok(made.ok === true && made.sessionId === 'sess-b', '新建结果按实返回新会话身份')
      ok(
        view.session?.sessionId === 'sess-b' && view.session?.isAgentRunning === true,
        '响应不清掉响应前已到的新会话状态（不再等一条可能不来的推送）',
        JSON.stringify(view.session)
      )
      ok(view.messages.some((m) => m.id === 'b-live'), '响应不清掉响应前已到的新会话消息', JSON.stringify(view.messages))
      ok(view.activeRunnerId === 'r2', '响应把运行身份对齐到新实例', view.activeRunnerId)

      useStore.getState().applyPush({
        ch: 'msg-update',
        runtime: { sessionId: 'sess-b', runId: 'r2', generation: 1 },
        payload: { id: 'b-live', patch: { textDelta: '!' } }
      })
      ok(
        useStore.getState().messages.find((m) => m.id === 'b-live')?.text === 'b-live!',
        '响应后按 id 的补丁仍能落到已铺上的消息'
      )
    }

    section('新建复用运行实例：不能把旧会话快照当成本次结果')
    {
      resetView({
        session: { sessionId: 'sess-a', sessionFile: 'A', cwd: 'C:/proj', isAgentRunning: true, isStreaming: true },
        messages: [msg('a1')],
        activeRunnerId: 'r0',
        sessionRuntimes: {
          'run:r2': snapshot('sess-old', {
            runId: 'r2',
            generation: 1,
            session: { sessionId: 'sess-old', sessionFile: 'old', cwd: 'C:/proj', isAgentRunning: false },
            messages: [msg('old-msg')]
          })
        }
      })
      host.newSessionResult = { ok: true, id: 'r2', runId: 'r2', generation: 2 }
      await useStore.getState().newSession({ cwd: 'C:/proj' })
      await settle()
      const view = useStore.getState()
      ok(!view.messages.some((m) => m.id === 'old-msg'), '复用实例时旧会话快照不被当成本次新建内容', JSON.stringify(view.messages))
      ok(view.session === null, '复用实例且新帧未到时保持空白，不显示旧会话状态')
      ok(view.activeRunnerId === 'r2', '运行身份仍对齐到目标实例')
    }

    section('新建复用当前实例：旧状态晚到也不能抢回视图')
    {
      const oldState = { sessionId: 'sess-old', sessionFile: 'old', cwd: 'C:/proj', isAgentRunning: false }
      const oldRuntime = { sessionId: 'sess-old', runId: 'r2', generation: 3 }
      const oldRunner = { ...oldRuntime, id: 'r2', isActive: true, running: false }
      resetView({
        session: oldState,
        messages: [msg('old-msg')],
        activeRunnerId: 'r2',
        runners: [oldRunner],
        sessionRuntimes: { 'sess-old': snapshot('sess-old', { ...oldRuntime, session: oldState, messages: [msg('old-msg')] }) }
      })
      host.runnerStatuses = [oldRunner]
      host.newSessionResult = { ok: true, id: 'r2', runId: 'r2', sessionId: 'sess-new', generation: 3 }
      await useStore.getState().newSession({ cwd: 'C:/proj' })
      await useStore.getState().syncRunners()
      const push = (frame) => useStore.getState().applyPush(frame)
      push({ ch: 'runners', payload: [oldRunner] })
      push({ ch: 'state', runtime: oldRuntime, payload: oldState })
      ok(useStore.getState().session === null && useStore.getState().messages.length === 0, '已知新 ID 时旧 runner 状态和推送都不能恢复旧历史')
      push({ ch: 'state', runtime: { ...oldRuntime, sessionId: 'sess-new' }, payload: { ...oldState, sessionId: 'sess-new', sessionFile: 'new' } })
      ok(useStore.getState().session?.sessionId === 'sess-new' && useStore.getState().messages.length === 0, '新会话自己的状态能够落到视图')
      host.runnerStatuses = []
    }

    section('新建缺 generation：sessionId 未命中时不能用同 runId 兜底')
    {
      resetView({
        session: { sessionId: 'sess-a', sessionFile: 'A', cwd: 'C:/proj', isAgentRunning: true, isStreaming: true },
        messages: [msg('a1')],
        activeRunnerId: 'r0',
        sessionRuntimes: {
          'run:r2': snapshot('sess-old', {
            runId: 'r2',
            generation: 1,
            session: { sessionId: 'sess-old', sessionFile: 'old', cwd: 'C:/proj', isAgentRunning: false },
            messages: [msg('old-msg')]
          })
        }
      })
      host.newSessionResult = { ok: true, id: 'r2', runId: 'r2', sessionId: 'sess-new' }
      const made = await useStore.getState().newSession({ cwd: 'C:/proj' })
      await settle()
      const view = useStore.getState()
      ok(made.ok === true && made.sessionId === 'sess-new', '新建结果按实返回新会话身份')
      ok(
        !view.messages.some((m) => m.id === 'old-msg'),
        'generation 缺失时不能把同 runId 的旧快照当新会话内容',
        JSON.stringify(view.messages)
      )
      ok(view.session === null, 'generation 缺失且 sessionId 未命中时保持空白')
    }

    section('新建缺 sessionId / generation：不能凭 runId 认旧快照')
    {
      resetView({
        session: { sessionId: 'sess-a', sessionFile: 'A', cwd: 'C:/proj', isAgentRunning: true, isStreaming: true },
        messages: [msg('a1')],
        activeRunnerId: 'r0',
        sessionRuntimes: {
          'run:r2': snapshot('sess-old', {
            runId: 'r2',
            generation: 1,
            session: { sessionId: 'sess-old', sessionFile: 'old', cwd: 'C:/proj', isAgentRunning: false },
            messages: [msg('old-msg')]
          })
        }
      })
      host.newSessionResult = { ok: true, id: 'r2', runId: 'r2' }
      await useStore.getState().newSession({ cwd: 'C:/proj' })
      await settle()
      const view = useStore.getState()
      ok(
        !view.messages.some((m) => m.id === 'old-msg'),
        '同时缺 sessionId / generation 时不认缓存里的同 runId 旧快照',
        JSON.stringify(view.messages)
      )
      ok(view.session === null, '缺身份信息时保持空白，不显示旧会话状态')
    }

    section('新建 generation 明确：支持 pending→uuid 同代匹配')
    {
      resetView({
        session: { sessionId: 'sess-a', sessionFile: 'A', cwd: 'C:/proj', isAgentRunning: true, isStreaming: true },
        messages: [msg('a1')],
        activeRunnerId: 'r0',
        sessionRuntimes: {
          'pending:r2': snapshot('pending:r2', {
            runId: 'r2',
            generation: 3,
            session: { sessionId: 'pending:r2', sessionFile: 'B', cwd: 'C:/proj', isAgentRunning: true, isStreaming: true },
            messages: [msg('b-live')]
          })
        }
      })
      host.newSessionResult = { ok: true, id: 'r2', runId: 'r2', sessionId: 'sess-new', generation: 3 }
      await useStore.getState().newSession({ cwd: 'C:/proj' })
      await settle()
      const view = useStore.getState()
      ok(
        view.messages.some((m) => m.id === 'b-live'),
        'generation 一致时按 runId 找回 pending→uuid 的新会话快照',
        JSON.stringify(view.messages)
      )
      ok(view.session?.isAgentRunning === true, '找回的快照状态一并投影', JSON.stringify(view.session))
    }

    section('切回后台在跑的 A：立刻恢复实时状态并继续更新')
    {
      resetView({
        session: { sessionId: 'sess-b', sessionFile: 'B', cwd: 'C:/proj', isAgentRunning: false, isStreaming: false },
        messages: [msg('b1')],
        activeRunnerId: 'r2',
        runners: [
          { id: 'r1', runId: 'r1', sessionId: 'sess-a', generation: 2, isActive: false, running: true },
          { id: 'r2', runId: 'r2', sessionId: 'sess-b', generation: 1, isActive: true, running: false }
        ],
        sessionRuntimes: {
          'sess-a': snapshot('sess-a', {
            runId: 'r1',
            generation: 2,
            session: { sessionId: 'sess-a', sessionFile: 'A', cwd: 'C:/proj', isAgentRunning: true, isStreaming: true },
            messages: [msg('a-live')]
          })
        }
      })

      await useStore.getState().switchSession('A')
      await settle()
      const view = useStore.getState()
      ok(view.peekedSessionId === 'sess-a', '切回后视图身份钉到 A', view.peekedSessionId)
      ok(
        view.session?.sessionId === 'sess-a' && view.session?.isAgentRunning === true,
        '切回后立刻从缓存恢复 A 的实时运行状态（不再停在旧状态）',
        JSON.stringify(view.session)
      )
      ok(view.pendingActivation?.sessionFile === 'A', '只读预览记为待激活目标，等待发消息时再激活')
      ok(
        calls.every((call) => !/^(stopRunner|abort|abortSession)$/.test(call.split(':')[0])),
        '切换过程没有停止任何旧会话',
        calls.join(',')
      )

      useStore.getState().applyPush({
        ch: 'state',
        runtime: { sessionId: 'sess-a', runId: 'r1', generation: 2 },
        payload: statePayload('sess-a', false, 'A')
      })
      const finished = useStore.getState()
      ok(
        finished.session?.sessionId === 'sess-a' && finished.session?.isAgentRunning === false,
        '正在看的后台会话的完成帧会更新界面，不会永远停在「生成中」'
      )

      useStore.getState().applyPush({
        ch: 'state',
        runtime: { sessionId: 'sess-b', runId: 'r2', generation: 1 },
        payload: statePayload('sess-b', true, 'B')
      })
      const isolated = useStore.getState()
      ok(
        isolated.session?.sessionId === 'sess-a' && isolated.session?.isAgentRunning === false,
        '别的会话的帧只进缓存，不改当前视图'
      )
      ok(
        isolated.sessionRuntimes['sess-b']?.session?.isAgentRunning === true,
        '别的会话的实时状态落进自己的缓存'
      )
    }

    section('缓存与历史竞态：peek 历史不能删掉流式尾部')
    {
      resetView({
        session: { sessionId: 'sess-b', sessionFile: 'B', cwd: 'C:/proj', isAgentRunning: false },
        messages: [msg('b1')],
        activeRunnerId: 'r2',
        sessionRuntimes: {
          'sess-a': snapshot('sess-a', {
            runId: 'r1',
            generation: 2,
            session: { sessionId: 'sess-a', sessionFile: 'A', cwd: 'C:/proj', isAgentRunning: true, isStreaming: true },
            messages: [msg('cache-a')]
          })
        }
      })
      host.peekDelays.set('A', 60)
      const pending = useStore.getState().switchSession('A')
      const immediate = useStore.getState()
      ok(immediate.messages[0]?.id === 'cache-a', '切换瞬间先铺运行缓存的消息', immediate.messages[0]?.id)
      ok(immediate.session?.sessionId === 'sess-a', '缓存里的会话状态同时切换', JSON.stringify(immediate.session))
      await pending
      await settle()
      const afterPeek = useStore.getState()
      ok(afterPeek.messages[0]?.id === 'msg-A', 'peek 文件历史铺在骨架（前面）', afterPeek.messages[0]?.id)
      ok(
        afterPeek.messages.some((m) => m.id === 'cache-a'),
        'peek 不删掉同时存在于缓存里的消息（内存更新要保住）',
        JSON.stringify(afterPeek.messages)
      )
    }

    section('await peek 期间流式增量：后续按 id 的补丁仍有落点')
    {
      resetView({
        session: { sessionId: 'sess-b', sessionFile: 'B', cwd: 'C:/proj', isAgentRunning: false },
        messages: [msg('b1')],
        activeRunnerId: 'r2',
        runners: [
          { id: 'r1', runId: 'r1', sessionId: 'sess-a', generation: 2, isActive: false, running: true },
          { id: 'r2', runId: 'r2', sessionId: 'sess-b', generation: 1, isActive: true, running: false }
        ],
        sessionRuntimes: {
          'sess-a': snapshot('sess-a', {
            runId: 'r1',
            generation: 2,
            session: { sessionId: 'sess-a', sessionFile: 'A', cwd: 'C:/proj', isAgentRunning: true, isStreaming: true },
            messages: [msg('m-user'), msg('m-live', 'hel')]
          })
        }
      })
      host.peekResults.set('A', { messages: [msg('m-user')], sessionId: 'sess-a', truncated: 0, total: 1 })
      host.peekDelays.set('A', 60)

      const pending = useStore.getState().switchSession('A')
      await sleep(10)
      useStore.getState().applyPush({
        ch: 'msg-update',
        runtime: { sessionId: 'sess-a', runId: 'r1', generation: 2 },
        payload: { id: 'm-live', patch: { textDelta: 'lo' } }
      })
      await pending
      await settle()
      const view = useStore.getState()
      ok(
        view.messages.find((m) => m.id === 'm-live')?.text === 'hello',
        'peek 不能让文件里的半截覆盖内存里更完整的流式版本',
        JSON.stringify(view.messages)
      )
      useStore.getState().applyPush({
        ch: 'msg-update',
        runtime: { sessionId: 'sess-a', runId: 'r1', generation: 2 },
        payload: { id: 'm-live', patch: { textDelta: '!' } }
      })
      await flushPatches()
      ok(
        useStore.getState().messages.find((m) => m.id === 'm-live')?.text === 'hello!',
        'peek 之后按 id 的补丁仍能落到流式消息上'
      )
    }

    section('权威 sync 只有用户历史：保住正在流式的助手尾部')
    {
      resetView({
        session: { sessionId: 'sess-a', sessionFile: 'A', cwd: 'C:/proj', isAgentRunning: true, isStreaming: true },
        messages: [{ id: 'm-user', role: 'user', text: 'u', timestamp: 1 }, msg('m-live', '已流式两百多字')],
        activeRunnerId: 'r1',
        runners: [{ id: 'r1', runId: 'r1', sessionId: 'sess-a', generation: 2, isActive: true }]
      })
      const runtime = { sessionId: 'sess-a', runId: 'r1', generation: 2 }
      useStore.getState().applyPush({ ch: 'state', runtime, payload: statePayload('sess-a', true, 'A') })
      useStore.getState().applyPush({ ch: 'sync', runtime, payload: [{ id: 'm-user', role: 'user', text: 'u', timestamp: 1 }] })
      ok(
        useStore.getState().messages.some((m) => m.id === 'm-live'),
        '权威 sync 只有用户历史时不删掉流式助手尾部',
        JSON.stringify(useStore.getState().messages.map((m) => m.id))
      )
      useStore.getState().applyPush({
        ch: 'msg-update',
        runtime,
        payload: { id: 'm-live', patch: { textDelta: '！' } }
      })
      await flushPatches()
      ok(
        useStore.getState().messages.find((m) => m.id === 'm-live')?.text === '已流式两百多字！',
        'sync 之后按 id 的增量仍有落点'
      )
      useStore.getState().applyPush({ ch: 'state', runtime, payload: statePayload('sess-a', false, 'A') })
      useStore.getState().applyPush({ ch: 'sync', runtime, payload: [] })
      ok(useStore.getState().messages.length === 0, '清空会话后空 sync 生效，不复活旧历史')
    }

    section('文件历史确实更新：旧缓存的独有消息不补回')
    {
      resetView({
        session: { sessionId: 'sess-b', sessionFile: 'B', cwd: 'C:/proj', isAgentRunning: false },
        messages: [msg('b1')],
        activeRunnerId: 'r2',
        sessionRuntimes: {
          'sess-a': snapshot('sess-a', {
            runId: 'r1',
            generation: 2,
            session: { sessionId: 'sess-a', sessionFile: 'A', cwd: 'C:/proj', isAgentRunning: false },
            messages: [msg('m-stale'), msg('m-1')]
          })
        }
      })
      host.peekResults.set('A', {
        messages: [msg('m-1'), { ...msg('m-new'), timestamp: 5 }],
        sessionId: 'sess-a',
        truncated: 0,
        total: 2
      })

      await useStore.getState().switchSession('A')
      await settle()
      const view = useStore.getState()
      ok(!view.messages.some((m) => m.id === 'm-stale'), '文件明显更新时，旧缓存的独有消息不补在末尾', JSON.stringify(view.messages))
      ok(view.messages.some((m) => m.id === 'm-new'), '文件里较新的历史保留')
    }

    section('mergePeekedHistory：同 id 取更完整、内存尾部保留')
    {
      const file = [{ id: 'x', role: 'assistant', text: 'he', timestamp: 1 }]
      const live = [{ id: 'x', role: 'assistant', text: 'hello', timestamp: 1 }]
      ok(mergePeekedHistory(file, live)[0]?.text === 'hello', '同 id 同 timestamp 取内容更完整的内存版本')
      ok(
        mergePeekedHistory([], live) === live && mergePeekedHistory(file, []) === file,
        '一侧为空时直接返回另一侧'
      )
      const merged = mergePeekedHistory(
        [{ id: 'a', role: 'user', text: 'a', timestamp: 1 }],
        [{ id: 'a', role: 'user', text: 'a', timestamp: 1 }, { id: 'b', role: 'assistant', text: 'tail', timestamp: 1 }]
      )
      ok(merged.map((m) => m.id).join(',') === 'a,b', '内存里多出来的尾部按原顺序补在末尾', JSON.stringify(merged.map((m) => m.id)))
      ok(
        mergePeekedHistory([{ id: 'a', role: 'user', text: 'a', timestamp: 9 }], [{ id: 'b', role: 'assistant', text: 'old', timestamp: 1 }])[0]?.id === 'a',
        '文件明显更新时整份以文件为准，不混入旧缓存'
      )
      ok(
        mergePeekedHistory(
          [{ id: 'x', role: 'assistant', text: 'he', timestamp: 1, entryId: 'entry-x' }],
          [{ id: 'x', role: 'assistant', text: 'hello', timestamp: 1 }]
        )[0]?.entryId === 'entry-x',
        '取内存更完整版本时仍保留文件侧的 fork 锚点 entryId'
      )
    }

    section('queue-reclaimed：后台缓存队列被清掉，不与草稿重复')
    {
      resetView({
        session: { sessionId: 'sess-b', sessionFile: 'B', cwd: 'C:/proj', isAgentRunning: false },
        activeRunnerId: 'r2',
        sessionRuntimes: {
          'sess-a': snapshot('sess-a', {
            runId: 'r1',
            generation: 2,
            session: { sessionId: 'sess-a', sessionFile: 'A', cwd: 'C:/proj', isAgentRunning: true, isStreaming: true },
            queue: { steering: [{ id: 'q1', text: '排队的话' }], followUp: [] }
          })
        }
      })
      useStore.getState().applyPush({
        ch: 'queue-reclaimed',
        payload: { sessionId: 'sess-a', steering: ['排队的话'], followUp: [] }
      })
      const view = useStore.getState()
      ok(
        view.sessionRuntimes['sess-a']?.queue.steering.length === 0 && view.sessionRuntimes['sess-a']?.queue.followUp.length === 0,
        '收回后台会话队列后，缓存队列清空，不与草稿重复',
        JSON.stringify(view.sessionRuntimes['sess-a']?.queue)
      )
      ok(
        !(view.sessionRuntimes['sess-a']?.draft ?? '').includes('排队的话'),
        '后台会话收回的文本先暂存，不直接写进它的草稿（避免与恢复队列重复）'
      )
      useStore.setState({ session: { ...view.session, sessionId: 'sess-a', sessionFile: 'A' } })
      const back = useStore.getState()
      ok(
        (back.queueRestore ?? '').includes('排队的话'),
        '切到该会话时，暂存的文本回填进输入框',
        String(back.queueRestore)
      )
      ok(view.queue === EMPTY_QUEUE || view.queue.steering.length === 0, '当前视图不是该会话时不误改它的队列')
    }

    section('快速切换：迟到的 peek 不覆盖较新选择')
    {
      resetView({
        session: { sessionId: 'sess-b', sessionFile: 'B', cwd: 'C:/proj', isAgentRunning: false },
        messages: [],
        activeRunnerId: 'r2'
      })
      host.peekDelays.set('A', 150)
      host.peekDelays.set('B', 20)
      const first = useStore.getState().switchSession('A')
      await sleep(30)
      const second = useStore.getState().switchSession('B')
      await Promise.all([first, second])
      await settle()
      const view = useStore.getState()
      ok(view.messages[0]?.id === 'msg-B', '后点的会话胜出', view.messages[0]?.id)
      ok(view.pendingActivation?.sessionFile === 'B', '待激活目标是最后一次点击', view.pendingActivation?.sessionFile)
      ok(
        calls.filter((call) => call === 'peek:A').length === 1 && !calls.includes('select:A'),
        '过期的点击不再向主进程请求激活',
        calls.join(',')
      )
    }

    section('清队列的目标应在等待新建会话之前固定')
    {
      resetView({ session: statePayload('sess-a', true, 'A'), activeRunnerId: 'run-sess-a',
        queue: { steering: [], followUp: [{ id: 'a1', text: '只清 A' }] } })
      host.runnerStatuses = [sessionA, sessionB].map(s => ({
        id: `run-${s.id}`, runId: `run-${s.id}`, sessionId: s.id, sessionFile: s.path, generation: 1, running: true
      }))
      host.selectDeferred = false
      host.creating = Promise.withResolvers()
      const created = useStore.getState().newSession({ scope: 'global' })
      const clear = useStore.getState().applyQueueOp({ op: 'clear' })
      await useStore.getState().switchSession('B')
      useStore.setState({ queue: { steering: [], followUp: [{ id: 'b1', text: '保留 B' }] } })
      host.creating.resolve()
      await Promise.all([created, clear])
      delete host.creating
      ok(useStore.getState().peekedSessionId === 'sess-b', '真实切换已进入 B')
      ok(!calls.includes('clear:sess-b'), 'A 的清空请求不得以 B 的有效身份送入 IPC', calls.join(','))
    }

    section('迟到的新建响应不覆盖较新选择')
    {
      resetView({
        session: { sessionId: 'sess-a', sessionFile: 'A', cwd: 'C:/proj', isAgentRunning: true, isStreaming: true },
        messages: [msg('a1')],
        activeRunnerId: 'r0',
        sessionRuntimes: {
          'sess-a': snapshot('sess-a', {
            runId: 'r1',
            generation: 2,
            session: { sessionId: 'sess-a', sessionFile: 'A', cwd: 'C:/proj', isAgentRunning: true, isStreaming: true },
            messages: [msg('a1')]
          })
        }
      })
      host.newSessionResult = { ok: true, id: 'r-late', runId: 'r-late' }
      host.newSessionDelay = 120

      const created = useStore.getState().newSession({ scope: 'global' })
      await sleep(20)
      const switched = useStore.getState().switchSession('A')
      const made = await created
      await switched
      await settle()
      const view = useStore.getState()
      ok(view.activeRunnerId !== 'r-late', '迟到的新建响应不把运行身份改回新实例', view.activeRunnerId)
      ok(view.session?.sessionId === 'sess-a', '迟到的响应不覆盖新选择的会话状态', JSON.stringify(view.session))
      ok(view.peekedSessionId === 'sess-a', '迟到的响应不清掉新选择的视图身份', view.peekedSessionId)
      ok(made.ok === true && made.runId === 'r-late', '新建结果仍按实返回给调用方（工作树登记等副作用需要）')
    }
  } finally {
    restoreGlobals()
  }
}

export async function runSessionConcurrencyFinalEdgesTests(ok) {
  const section = (name) => console.log(`\n## ${name}`)
  const temp = await mkdtemp(join(tmpdir(), 'yan-final-edges-'))

  const bundleToFile = async (entry, name, plugins) => {
    const outfile = join(temp, name)
    await bundleTest({
      entryPoints: [fileURLToPath(new URL(entry, import.meta.url))],
      outfile,
      logLevel: 'silent',
      ...(plugins ? { plugins } : {})
    })
    return import(pathToFileURL(outfile).href)
  }

  const { submitComposerInput } = await bundleToFile('../src/renderer/src/lib/composer-submit.ts', 'composer-submit.mjs')

  function makePort(overrides = {}) {
    const calls = { runBash: [], clearText: 0, clearAll: 0, restoreText: [], restoreAttachments: [], notify: [] }
    const state = { text: overrides.text ?? '', attachments: overrides.attachments ?? [] }
    const port = {
      get text() {
        return state.text
      },
      get attachments() {
        return state.attachments
      },
      commands: [],
      models: [],
      t: (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key),
      actions: {
        runBash: async (cmd, options) => {
          calls.runBash.push({ cmd, options })
          return overrides.runBash ? overrides.runBash(cmd, options) : { ok: true }
        },
        openSettings: () => {},
        newSession: () => {},
        compact: () => {},
        openBrowser: () => {},
        setModel: () => {},
        exportHtml: () => {},
        copyLastReply: () => {},
        clone: () => {},
        setManualTitle: () => {},
        setThinking: () => {},
        notify: (level, text) => calls.notify.push({ level, text })
      },
      session: null,
      thinkingLevels: [],
      roundRunning: false,
      isCompacting: false,
      clearText: () => {
        calls.clearText += 1
        state.text = ''
      },
      clearAll: () => {
        calls.clearAll += 1
        state.text = ''
        state.attachments = []
      },
      restoreText: (raw) => {
        calls.restoreText.push(raw)
        state.text = state.text ? `${raw}\n${state.text}` : raw
      },
      restoreAttachments: (saved) => {
        calls.restoreAttachments.push(saved)
        state.attachments = [...saved, ...state.attachments.filter((item) => !saved.some((kept) => kept.id === item.id))]
      },
      readAttachments: () => state.attachments,
      send: async () => true,
      holdSend: () => {},
      focusComposer: () => {}
    }
    return { port, calls, state }
  }

  const attachment = (id) => ({ id, kind: 'image', name: `${id}.png`, data: 'AAAA', mimeType: 'image/png', size: 4 })

  section('composer-submit：`!` 成功只清文字')
  {
    const { port, calls, state } = makePort({ text: '!echo hi', attachments: [attachment('a1')] })
    const outcome = await submitComposerInput(port)
    ok(outcome === 'handled', '`!` 返回 handled', outcome)
    ok(calls.runBash.length === 1 && calls.runBash[0].cmd === 'echo hi', '命令去掉前缀与空白后直执行', JSON.stringify(calls.runBash[0]))
    ok(calls.runBash[0].options === undefined, '单个 `!` 不带 excludeFromContext', JSON.stringify(calls.runBash[0].options))
    ok(calls.clearText === 1 && calls.clearAll === 0, '成功只清文字、不动附件', JSON.stringify(calls))
    ok(state.text === '', '成功后草稿清空')
    ok(calls.restoreText.length === 0 && calls.restoreAttachments.length === 0, '成功不恢复')
    ok(state.attachments.length === 1, '附件留在输入框（沿用既有行为）')
  }

  section('composer-submit：`!!` 保留 excludeFromContext 且失败恢复')
  {
    const { port, calls, state } = makePort({
      text: '!!rm -rf build',
      attachments: [attachment('a1')],
      runBash: () => ({ ok: false, error: '同 cwd 冲突' })
    })
    const outcome = await submitComposerInput(port)
    ok(outcome === 'handled', '`!!` 失败仍返回 handled', outcome)
    ok(calls.runBash[0].cmd === 'rm -rf build', '`!!` 去掉两个前缀', calls.runBash[0].cmd)
    ok(calls.runBash[0].options?.excludeFromContext === true, '`!!` 的 excludeFromContext 不丢', JSON.stringify(calls.runBash[0].options))
    ok(state.text === '!!rm -rf build', '失败把命令原文放回草稿', JSON.stringify(state.text))
    ok(calls.restoreAttachments.length === 1, '失败把附件快照交回恢复', JSON.stringify(calls.restoreAttachments))
    ok(state.attachments.filter((a) => a.id === 'a1').length === 1, '附件恢复不产生重复', JSON.stringify(state.attachments))
  }

  section('composer-submit：runBash 抛异常也恢复')
  {
    const { port, calls, state } = makePort({
      text: '!deploy',
      attachments: [attachment('a1')],
      runBash: () => {
        throw new Error('通道断开')
      }
    })
    const outcome = await submitComposerInput(port)
    ok(outcome === 'handled', '抛异常仍返回 handled', outcome)
    ok(state.text === '!deploy', '抛异常把命令原文放回草稿', JSON.stringify(state.text))
    ok(calls.restoreAttachments.length === 1, '抛异常把附件放回')
    ok(calls.notify.some((n) => n.level === 'error' && /通道断开/.test(n.text)), '抛异常给出错误提示', JSON.stringify(calls.notify))
  }

  section('composer-submit：旧 void 返回视为已执行')
  {
    const { port, calls, state } = makePort({ text: '!whatever', runBash: () => undefined })
    const outcome = await submitComposerInput(port)
    ok(outcome === 'handled', 'void 返回仍 handled', outcome)
    ok(calls.clearText === 1 && calls.restoreText.length === 0, '旧实现不恢复，保持原行为', JSON.stringify(calls))
    ok(state.text === '', '旧实现成功后草稿清空')
  }

  section('composer-submit：恢复不覆盖 await 期间的新草稿')
  {
    const { port, calls, state } = makePort({
      text: '!long-task',
      runBash: () => {
        state.text = '用户新敲的内容'
        return { ok: false, error: '失败' }
      }
    })
    await submitComposerInput(port)
    ok(state.text.includes('!long-task') && state.text.includes('用户新敲的内容'), '恢复是追加式：命令与 await 期间的新草稿都在', JSON.stringify(state.text))
    ok(calls.restoreText[0] === '!long-task', '恢复的正是原始命令原文', JSON.stringify(calls.restoreText))
  }

  section('composer-submit：只有 `!` 没有命令时不执行')
  {
    const { port, calls } = makePort({ text: '!' })
    const outcome = await submitComposerInput(port)
    ok(outcome === 'empty', '空命令返回 empty', outcome)
    ok(calls.runBash.length === 0 && calls.clearText === 0, '空命令不调用 runBash、不清草稿', JSON.stringify(calls))
  }
}

await runSuite(import.meta.url, async (ok) => {
  await runSessionConcurrencyFrontendTests(ok)
  await runSessionConcurrencyFinalEdgesTests(ok)
})
