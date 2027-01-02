import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { makeRunnerAgent } from './lib/runner-test-fixture.mjs'
import { remoteHostElectronStub } from './lib/electron-test-fixtures.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, _, { compileInline, tempDir, withEnv }) => {
  const dir = await tempDir(), id = 'background', native = 'openai-codex'
  const file = join(dir, 'background.jsonl'), disk = join(dir, 'waits.json'), fixture = join(dir, 'quota.json')
  const errorAt = Date.now() - 400000
  const head = { type: 'session', id, cwd: dir, timestamp: new Date(errorAt).toISOString() }
  const user = { type: 'message', id: 'm1', parentId: null, message: { role: 'user', content: 'task', timestamp: errorAt - 1 } }
  const failed = { type: 'message', id: 'm2', parentId: 'm1', message: { role: 'assistant', provider: native, model: 'm', content: [], stopReason: 'error', errorMessage: 'usage limit has been reached', timestamp: errorAt } }
  await writeFile(file, [head, user, failed].map(x => JSON.stringify(x)).join('\n') + '\n')
  await withEnv({ YAN_USER_DATA: dir, YAN_PROBE: '1', YAN_DEBUG_QUOTA_FIXTURE: fixture, YAN_SESSIONS_DIR: dir, YAN_DATA_DIR: join(dir, 'data'), YAN_PI_DIR: join(dir, 'pi') }, async () => {
    const M = await compileInline(`
      export { CodexRpc } from './src/main/codex-rpc'
      export { installCodexLogin, codexInstances, removeCodexAccount } from './src/main/codex-accounts'
      export { AgentController } from './src/main/agent'
      export { RunnerRegistry } from './src/main/runners'
      export { configureRemoteHost } from './src/main/remote-host'
      export { readSessionMessages } from './src/main/session-reader'
      export { createQuotaHost, quotaTail } from './src/main/quota-resume-host'
      export { setSessionFlags, archiveSessionsBatch, isSessionArchived } from './src/main/session-layout'
      export { listSessionArchiveCandidates } from './src/main/sessions'
      export { runAutoArchiveSweep } from './src/main/session-auto-archive'
      export { modelErrorNotice } from './src/shared/model-errors'
      export { QUOTA_RESUME_PROMPT } from './src/shared/quota-resume'
    `, { plugins: [remoteHostElectronStub()], external: ['@modelcontextprotocol/*'] })
    const account = name => ({ type: 'oauth', accountId: name, expires: Date.now() + 3600000, refresh: 'fake',
      access: 'test.' + Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: name, chatgpt_user_id: name } })).toString('base64url') + '.sig' })
    const signal = new AbortController().signal
    await M.installCodexLogin(account('B'), signal)
    await M.installCodexLogin(account('A'), signal)
    const slots = await M.codexInstances()
    const [provider, primary] = slots.keys()
    await M.codexInstances({ sessionId: id, provider })
    await writeFile(fixture, JSON.stringify([{ provider, windows: [{ id: '5h', used: 1, total: 100 }] },
      { provider: primary, windows: [{ id: '5h', used: 100, total: 100, resetAt: Date.now() + 3600000 }] }]))
    const history = (await M.readSessionMessages(file)).messages
    ok(M.quotaTail(history) === errorAt, '重读 pi 错误历史可定位到原任务')
    for (const raw of ['HTTP 429 too many requests', '401 unauthorized', '402 insufficient balance']) {
      ok(!M.quotaTail([{ role: 'assistant', error: M.modelErrorNotice(raw), timestamp: errorAt }]), raw + ' 不触发自动等待')
    }
    const sent = [], errors = [], pushes = []
    const foreground = makeRunnerAgent({ state: { sessionId: 'visible', cwd: dir } })
    let messages = history
    const bridge = new M.CodexRpc([], true)
    const background = makeRunnerAgent({
      state: { sessionId: id, cwd: dir, sessionFile: file, model: { provider: native, id: 'm' } },
      async start() {
        const restored = await bridge.command('get_state', {}, async () => ({ success: true, data: { ...this.state, hostCodex: true } }))
        this.state = restored.data
        return { ok: true, openedSessionFile: file }
      },
      async getMessages() { return messages },
      async send(prompt, images, mode, scope, generation, task, claim) {
        if (!claim()) return { ok: false }
        const result = await bridge.command('prompt', { message: prompt }, async () => {
          const grant = await bridge.grant({ sessionId: id })
          assert.equal(grant === account('B').access, true)
          sent.push({ prompt, generation, id: this.state.sessionId })
          return { success: true }
        })
        return { ok: result.success }
      }
    })
    let first = true
    const registry = new M.RunnerRegistry({ limit: 2, createAgent: () => { if (first) { first = false; return foreground }; return background } })
    M.configureRemoteHost({ runners: () => registry, ac: () => registry.active(), validateCwd: async cwd => ({ ok: true, cwd }), projectIdForCwd: () => undefined,
      pushRunners() {}, sessionChains: { load: async () => {}, representativeOf: () => null, chains: () => [] } })
    await registry.startPrimary(dir)
    const awake = []
    const host = () => M.createQuotaHost(disk, msg => pushes.push(msg), error => errors.push(String(error)), waiting => awake.push(waiting))
    const old = host()
    old.start(true)
    old.service.arm({ sessionId: id, provider, errorAt })
    old.service.arm({ sessionId: 'another', provider, errorAt })
    old.service.cancel('another')
    ok(awake.at(-1) === true, '取消另一会话后后台等待仍保持唤醒，无需前台窗口')
    old.service.stop()
    awake.length = 0
    const saved = JSON.parse(await readFile(disk, 'utf8'))
    saved.waits[0].armedAt = errorAt
    await writeFile(disk, JSON.stringify(saved))
    const next = host()
    next.start(true)
    ok(awake.at(-1) === true, '重启读回等待即保持唤醒，不依赖窗口或首次轮询')
    const service = next.service
    const check = async () => { service.wake(); clearTimeout(service.timer); await service.tick() }
    try {
      await check(); await check()
      ok(sent.length === 1 && sent[0].prompt === M.QUOTA_RESUME_PROMPT && sent[0].generation && sent[0].id === id, `重启消费一次，目标为后台实例：${JSON.stringify({ sent, errors, waits: service.snapshot() })}`)
      ok(awake.at(-1) === false, '后台续跑消费最后一个等待后释放等待唤醒')
      ok(registry.active() === foreground && foreground.calls.switchSession.length === 0, '不激活后台实例，也不切换前台历史')
      ok(!JSON.parse(await readFile(disk, 'utf8')).waits.length, '已消费等待不再落盘')
      service.setEnabled(false)
      ok(await next.command('arm', id, undefined, background), '关闭时仍可手动等待')
      const wait = service.view(id)
      ok(!await next.command('cancel', id, wait.armedAt - 1, foreground) && !!service.view(id), '过期取消不能影响新等待')
      await M.setSessionFlags({ sessionId: id, cwd: dir, sessionFile: file }, { archived: true })
      ok(!service.view(id) && awake.at(-1) === false, '归档取消等待并释放唤醒')
      const late = await next.command('arm', id, undefined, background)
      service.cancel(id)
      service.setEnabled(true)
      service.exhausted(id, provider, errorAt)
      await check()
      const automatic = !!service.view(id)
      ok(!late && !automatic && awake.at(-1) === false,
        '归档后拒绝迟到的手动登记，自动登记也不得继续等待额度', JSON.stringify({ late, automatic }))
      await M.setSessionFlags({ sessionId: id, cwd: dir, sessionFile: file }, { archived: false })
      service.setEnabled(true); service.arm({ sessionId: id, provider, errorAt })
      const sweep = async () => M.runAutoArchiveSweep({
        sessions: await M.listSessionArchiveCandidates([]), days: 3, busyFiles: [], archive: M.archiveSessionsBatch, now: Date.now() + 4 * 86_400_000
      })
      await sweep()
      ok(!!service.view(id) && !await M.isSessionArchived(id), '等周额度超过自动归档天数的会话不算闲置：不归档，等待还在')
      service.cancel(id)
      await sweep()
      ok(await M.isSessionArchived(id), '不再等额度后照常自动归档')
      await M.setSessionFlags({ sessionId: id, cwd: dir, sessionFile: file }, { archived: false })
      service.arm({ sessionId: id, provider, errorAt })
      await M.archiveSessionsBatch([id]); ok(!service.view(id), '自动归档取消等待')
      await M.setSessionFlags({ sessionId: id, cwd: dir, sessionFile: file }, { archived: false })
      messages = [...history, { role: 'user', text: 'new', timestamp: Date.now() }]
      service.arm({ sessionId: id, provider, errorAt })
      service.waits.get(id).resetAt = errorAt; service.lastStart = -Infinity
      await check()
      ok(awake.at(-1) === false, '放弃续跑也释放唤醒')
      ok(sent.length === 1 && !service.view(id), '历史已有新任务时不续跑')
      messages = history
      const originalSend = background.send
      const ctl = new M.AgentController({ cwd: dir, push() {} })
      ctl.state = background.getState()
      ctl.messages = history
      ctl.refreshState = async () => {}
      let calls = 0
      let respond = () => ({ success: false, error: 'prompt not accepted' })
      ctl.rpc = { running: true, command: async type => {
        assert.equal(type, 'prompt')
        calls++
        assert.equal(JSON.parse(await readFile(disk, 'utf8')).waits.length, 0)
        return respond()
      } }
      let armedAt
      const attempt = async () => {
        service.arm({ sessionId: id, provider, errorAt })
        armedAt = service.view(id).armedAt
        service.waits.get(id).resetAt = errorAt
        service.lastStart = -Infinity
        await check()
      }
      try {
        background.send = (...args) => {
          ctl.capabilityOpts = { runnerGeneration: args[4] }
          return ctl.send(...args)
        }
        await attempt()
        const persisted = JSON.parse(await readFile(disk, 'utf8')).waits
        ok(calls === 1 && ctl.queue.isEmpty() && service.view(id) && persisted.some(w => w.sessionId === id && w.provider === provider && w.errorAt === errorAt && w.resetAt > Date.now()),
          'RPC 明确拒收且原错误仍在时，恢复持久等待并退避', JSON.stringify({ calls, empty: ctl.queue.isEmpty(), persisted }))
        service.lastStart = -Infinity
        await check()
        ok(calls === 1, '退避期间不重复提交')
        respond = () => { throw new Error('timed out') }
        await attempt()
        await check()
        ok(calls === 2 && !service.view(id) && !JSON.parse(await readFile(disk, 'utf8')).waits.length, '超时结果不明，不能恢复或重发')
        for (const invalidate of [
          () => next.command('cancel', id, armedAt, background), () => service.accountChanged(provider),
          () => { messages = [...history, { role: 'user', text: 'new' }] }
        ]) {
          service.cancel(id)
          respond = async () => { await invalidate(); return { success: false } }
          const before = calls
          await attempt()
          ok(calls === before + 1 && !service.view(id), '取消、换号或历史变化后拒收不复活')
          messages = history
        }
        service.cancel(id)
        ctl.refreshState = async () => { throw new Error('refresh failed after acceptance') }
        respond = () => ({ success: true, data: { disposition: 'queued' } })
        const before = calls
        await attempt()
        await check()
        ok(calls === before + 1 && !ctl.queue.isEmpty() && !service.view(id), '已接收只发送一次')
      } finally {
        background.send = originalSend
        service.cancel(id)
      }
      await M.removeCodexAccount(slots.get(provider))
      service.arm({ sessionId: id, provider, errorAt })
      service.waits.get(id).resetAt = errorAt; service.lastStart = -Infinity
      await check()
      ok(sent.length === 1 && !errors.length, '即使删除前查到额度充足，删号后也不能向主号投递')
      await writeFile(fixture, '[]')
      service.arm({ sessionId: id, provider, errorAt })
      await check()
      ok(!service.view(id) && awake.at(-1) === false && !errors.length, '确认编号账号已删除后，停止轮询并释放等待唤醒')
    } finally {
      service.stop(); await registry.stopAll()
    }
  })
})
