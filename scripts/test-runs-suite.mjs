import { runSuite } from './lib/test-suite.mjs'
import { createCountingAssertions } from './lib/test-report.mjs'
import { importTestOutput } from './lib/test-bundle.mjs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mock } from 'node:test'

await runSuite(import.meta.url, async (ok, compile) => {
  // runs-host-code-retry
  {
    const { ok: check, count: checks } = createCountingAssertions("✓ ")
    const tick = () => new Promise((resolve) => setImmediate(resolve))
    const until = async (predicate) => {
      const deadline = Date.now() + 5000
      while (!predicate()) {
        if (Date.now() > deadline) throw new Error('等待超时')
        await tick()
      }
    }
    const dir = await mkdtemp(join(tmpdir(), 'inkstone-runs-code-retry-'))
    try {
      const out = join(dir, 'host.mjs')
      const { createRunsHost } = await importTestOutput({ entryPoints: ['src/main/runs-host.ts'], outfile: out, logLevel: 'silent' })
      mock.timers.enable({ apis: ['setTimeout'] })

      async function exhaust(label, pushes, host, now) {
        const failures = () => pushes.filter((m) => m.ch === 'log' && m.payload.text.includes('分配失败')).length
        const delays = [1_000, 5_000, 30_000]
        host.observerFor()({ sessionId: label }, { type: 'agent-start' })
        for (let i = 0; i < delays.length; i += 1) {
          await until(() => failures() === i + 1)
          mock.timers.tick(delays[i])
        }
        await until(() => pushes.some((m) => m.ch === 'notify'))
        return now
      }

      {
        let now = 1_000
        const root = join(dir, 'a')
        const pushes = []
        const host = await createRunsHost({ root, push: (m) => pushes.push(m), now: () => now, newRunId: () => 'run-a' })
        await mkdir(join(root, 'session-codes.json'), { recursive: true })
        await exhaust('s-a', pushes, host, now)
        const logs = () => pushes.filter((m) => m.ch === 'log').length
        check(host.snapshot().runs.length === 0, '连续失败：运行不登记')
        const before = logs()
        now += 10_000
        host.observerFor()({ sessionId: 's-a' }, { type: 'activity', activity: 'streaming' })
        await tick()
        check(logs() === before && host.snapshot().runs.length === 0, '60 秒内的普通信号不触发重试')
        await rm(join(root, 'session-codes.json'), { recursive: true, force: true })
        now += 61_000
        host.observerFor()({ sessionId: 's-a' }, { type: 'agent-start' })
        await until(() => host.snapshot().runs.some((r) => r.sessionId === 's-a'))
        check(host.snapshot().runs.find((r) => r.sessionId === 's-a').phase.kind === 'running', '超过 60 秒后下一条信号清除 failed 并重试成功')
        await host.dispose()
      }

      {
        let now = 1_000
        const root = join(dir, 'b')
        const pushes = []
        const host = await createRunsHost({ root, push: (m) => pushes.push(m), now: () => now, newRunId: () => 'run-b' })
        await mkdir(join(root, 'session-codes.json'), { recursive: true })
        await exhaust('s-b', pushes, host, now)
        await rm(join(root, 'session-codes.json'), { recursive: true, force: true })
        now += 1_000
        host.observerFor()({ sessionId: 's-b' }, { type: 'agent-start' })
        await until(() => host.snapshot().runs.some((r) => r.sessionId === 's-b'))
        check(true, '失败后不足 60 秒收到该会话 agent-start 也立即重试成功')
        await host.dispose()
      }
      mock.timers.reset()
      console.log(`runs-host-code-retry: ${checks()} 项通过`)
    } finally {
      mock.timers.reset()
      await rm(dir, { recursive: true, force: true })
    }
    ok(true, "runs-host-code-retry")
  }
  // runs-runtime-ref
  {
    const oldEnvelope = (a, b) => {
      if (!a || !b) return false
      if (a.runId !== b.runId || a.generation !== b.generation) return false
      if (a.sessionId === b.sessionId) return true
      const pending = (value) => !value || value.startsWith('pending:')
      return pending(a.sessionId) || pending(b.sessionId)
    }
    const oldExpected = (runtime, expected) => {
      if (!runtime) return false
      if (expected.runId !== undefined && runtime.runId !== expected.runId) return false
      if (expected.generation !== undefined && runtime.generation !== expected.generation) return false
      if (expected.sessionId !== undefined && runtime.sessionId !== expected.sessionId) {
        if (!expected.sessionId.startsWith('pending:')) return false
      }
      return true
    }
    const oldExact = (a, b) => a.sessionId === b.sessionId && a.generation === b.generation
    function refs() {
      const out = []
      for (const runId of [undefined, 'r1', 'r2'])
        for (const sessionId of [undefined, '', 's1', 's2', 'pending:r1', 'pending:r2'])
          for (const generation of [undefined, 1, 2]) {
            const ref = {}
            if (runId !== undefined) ref.runId = runId
            if (sessionId !== undefined) ref.sessionId = sessionId
            if (generation !== undefined) ref.generation = generation
            out.push(ref)
          }
      return out
    }
    const { RuntimeRef } = await compile('src/shared/runs.ts')
    const a = { sessionId: 's', runId: 'r1', generation: 1, taskId: 'A' }
    const b = { ...a, taskId: 'B' }
    ok(!RuntimeRef.matches(b, a, 'expected'), '同一实例和代次的旧任务不匹配')
    ok(RuntimeRef.matches(b, { runId: 'r1', generation: 1 }, 'expected'), '兼容未指定任务的实例操作')
    const all = refs()
    let envelopeDiff = 0
    let expectedDiff = 0
    let exactDiff = 0
    for (const a of all) {
        for (const b of all) {
          if (RuntimeRef.matches(a, b, 'envelope') !== oldEnvelope(a, b)) envelopeDiff++
          if (RuntimeRef.matches(a, b, 'expected') !== oldExpected(a, b)) expectedDiff++
          if (a.runId === undefined && b.runId === undefined && RuntimeRef.matches(a, b, 'exact') !== oldExact(a, b)) exactDiff++
        }
      }
    ok(envelopeDiff === 0, 'envelope 与原 sameRuntimeEnvelope 在全部组合上一致', String(envelopeDiff))
    ok(expectedDiff === 0, 'expected 与原 targetMatchesExpected 在全部组合上一致', String(expectedDiff))
    ok(exactDiff === 0, 'exact 与原队列 sameOwner 的 sessionId/generation 比较一致', String(exactDiff))
    ok(RuntimeRef.matches(null, { runId: 'r1' }, 'expected') === false && RuntimeRef.matches({ runId: 'r1' }, undefined, 'envelope') === false, '任一侧缺失时不匹配')
    ok(RuntimeRef.matches({ runId: 'r1', generation: 1, sessionId: 'real' }, { runId: 'r1', generation: 1, sessionId: 'pending:r1' }, 'envelope'), 'pending: 过继到真实 sessionId 仍视为同一运行')
    ok(RuntimeRef.matches({ runId: 'r1', generation: 1, sessionId: 'real' }, { generation: 1, sessionId: 'pending:x' }, 'expected'), 'expected 侧的 pending: 不卡真实 sessionId')
    ok(!RuntimeRef.matches({ runId: 'r1', generation: 1, sessionId: 'real-1' }, { generation: 1, sessionId: 'real-2' }, 'expected'), '两个不同真实 sessionId 不能互换')
    ok(!RuntimeRef.matches({ runId: 'r1', generation: 2, sessionId: 'real' }, { runId: 'r1', generation: 1, sessionId: 'pending:r1' }, 'envelope'), '代次不同即不匹配')
    ok(RuntimeRef.isPendingSessionId('pending:r1') && !RuntimeRef.isPendingSessionId('') && !RuntimeRef.isPendingSessionId(undefined), 'pending: 判定')
  }
})
