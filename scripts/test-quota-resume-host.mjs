import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { makeRunnerAgent } from './lib/runner-test-fixture.mjs'
import { remoteHostElectronStub } from './lib/electron-test-fixtures.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, _, { compileInline, tempDir, withEnv }) => {
  const dir = await tempDir(), id = 'background', provider = 'fixture'
  const file = join(dir, 'background.jsonl'), disk = join(dir, 'waits.json'), fixture = join(dir, 'quota.json')
  const errorAt = Date.now() - 400000
  const head = { type: 'session', id, cwd: dir, timestamp: new Date(errorAt).toISOString() }
  const user = { type: 'message', id: 'm1', parentId: null, message: { role: 'user', content: 'task', timestamp: errorAt - 1 } }
  const failed = { type: 'message', id: 'm2', parentId: 'm1', message: { role: 'assistant', provider, model: 'm', content: [], stopReason: 'error', errorMessage: 'usage limit has been reached', timestamp: errorAt } }
  await writeFile(file, [head, user, failed].map(x => JSON.stringify(x)).join('\n') + '\n')
  await writeFile(fixture, JSON.stringify([{ provider, windows: [{ id: '5h', used: 1, total: 100 }] }]))
  await withEnv({ YAN_USER_DATA: dir, YAN_PROBE: '1', YAN_DEBUG_QUOTA_FIXTURE: fixture, YAN_SESSIONS_DIR: dir, YAN_DATA_DIR: join(dir, 'data'), YAN_PI_DIR: join(dir, 'pi') }, async () => {
    const M = await compileInline(`
      export { RunnerRegistry } from './src/main/runners'
      export { configureRemoteHost } from './src/main/remote-host'
      export { readSessionMessages } from './src/main/session-reader'
      export { createQuotaHost, quotaTail } from './src/main/quota-resume-host'
      export { setSessionFlags, archiveSessionsBatch } from './src/main/session-layout'
      export { modelErrorNotice } from './src/shared/model-errors'
      export { QUOTA_RESUME_PROMPT } from './src/shared/quota-resume'
    `, { plugins: [remoteHostElectronStub()] })
    const history = (await M.readSessionMessages(file)).messages
    ok(M.quotaTail(history) === errorAt, '重读 pi 错误历史可定位到原任务')
    for (const raw of ['HTTP 429 too many requests', '401 unauthorized', '402 insufficient balance']) {
      ok(!M.quotaTail([{ role: 'assistant', error: M.modelErrorNotice(raw), timestamp: errorAt }]), raw + ' 不触发自动等待')
    }
    const sent = [], errors = [], pushes = []
    const foreground = makeRunnerAgent({ state: { sessionId: 'visible', cwd: dir } })
    let messages = history
    const background = makeRunnerAgent({
      state: { sessionId: id, cwd: dir, sessionFile: file, model: { provider, id: 'm' } },
      async start() { return { ok: true, openedSessionFile: file } },
      async getMessages() { return messages },
      async send(prompt, images, mode, scope, generation, task, claim) {
        if (!claim()) return { ok: false }
        sent.push({ prompt, generation, id: this.state.sessionId })
        return { ok: true }
      }
    })
    let first = true
    const registry = new M.RunnerRegistry({ limit: 2, createAgent: () => { if (first) { first = false; return foreground }; return background } })
    M.configureRemoteHost({ runners: () => registry, ac: () => registry.active(), validateCwd: async cwd => ({ ok: true, cwd }), projectIdForCwd: () => undefined,
      pushRunners() {}, sessionChains: { load: async () => {}, representativeOf: () => null, chains: () => [] } })
    await registry.startPrimary(dir)
    const host = () => M.createQuotaHost(disk, msg => pushes.push(msg), error => errors.push(String(error)))
    const old = host()
    old.start(true)
    old.service.arm({ sessionId: id, provider, errorAt })
    old.service.stop()
    const saved = JSON.parse(await readFile(disk, 'utf8'))
    saved.waits[0].armedAt = errorAt
    await writeFile(disk, JSON.stringify(saved))
    const next = host()
    next.start(true)
    const service = next.service
    const check = async () => { service.wake(); clearTimeout(service.timer); await service.tick() }
    try {
      await check(); await check()
      ok(sent.length === 1 && sent[0].prompt === M.QUOTA_RESUME_PROMPT && sent[0].generation && sent[0].id === id, `重启消费一次，目标为后台实例：${JSON.stringify({ sent, errors, waits: service.snapshot() })}`)
      ok(registry.active() === foreground && foreground.calls.switchSession.length === 0, '不激活后台实例，也不切换前台历史')
      ok(!JSON.parse(await readFile(disk, 'utf8')).waits.length, '已消费等待不再落盘')
      service.setEnabled(false)
      ok(await next.command('arm', id, undefined, background), '关闭时仍可手动等待')
      const wait = service.view(id)
      ok(!await next.command('cancel', id, wait.armedAt - 1, foreground) && !!service.view(id), '过期取消不能影响新等待')
      await M.setSessionFlags({ sessionId: id, cwd: dir, sessionFile: file }, { archived: true })
      ok(!service.view(id), '归档取消等待')
      await M.setSessionFlags({ sessionId: id, cwd: dir, sessionFile: file }, { archived: false })
      service.setEnabled(true); service.arm({ sessionId: id, provider, errorAt })
      await M.archiveSessionsBatch([id]); ok(!service.view(id), '自动归档取消等待')
      await M.setSessionFlags({ sessionId: id, cwd: dir, sessionFile: file }, { archived: false })
      messages = [...history, { role: 'user', text: 'new', timestamp: Date.now() }]
      service.arm({ sessionId: id, provider, errorAt })
      service.waits.get(id).resetAt = errorAt; service.lastStart = -Infinity
      await check()
      ok(sent.length === 1 && !service.view(id), '历史已有新任务时不续跑')
    } finally {
      service.stop(); await registry.stopAll()
    }
  })
})
