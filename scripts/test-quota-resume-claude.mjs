import './lib/test-isolate.mjs'
import { join } from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { makeRunnerAgent } from './lib/runner-test-fixture.mjs'
import { remoteHostElectronStub } from './lib/electron-test-fixtures.mjs'
import { runSuite } from './lib/test-suite.mjs'

// 等额度期间没有任何 Claude 请求，访问令牌（约 8 小时）会先过期；续跑前要自己刷新，否则永远查不到额度
await runSuite(import.meta.url, async (ok, _, { compileInline, tempDir, withEnv }) => {
  const dir = await tempDir(), id = 'overnight'
  const file = join(dir, `${id}.jsonl`), disk = join(dir, 'waits.json'), auth = join(dir, 'pi', 'auth.json')
  const errorAt = Date.now() - 9 * 3600_000
  await mkdir(join(dir, 'pi'))
  await writeFile(file, [
    { type: 'session', id, cwd: dir, timestamp: new Date(errorAt).toISOString() },
    { type: 'message', id: 'm1', parentId: null, message: { role: 'user', content: 'task', timestamp: errorAt - 1 } },
    { type: 'message', id: 'm2', parentId: 'm1', message: { role: 'assistant', provider: 'anthropic', model: 'm', content: [], stopReason: 'error', errorMessage: 'usage limit has been reached', timestamp: errorAt } }
  ].map(x => JSON.stringify(x)).join('\n') + '\n')
  await withEnv({ YAN_USER_DATA: dir, YAN_SESSIONS_DIR: dir, YAN_DATA_DIR: join(dir, 'data'), YAN_PI_DIR: join(dir, 'pi') }, async () => {
    const M = await compileInline(`
      export { net } from 'electron'
      export { RunnerRegistry } from './src/main/runners'
      export { configureRemoteHost } from './src/main/remote-host'
      export { readSessionMessages } from './src/main/session-reader'
      export { createQuotaHost } from './src/main/quota-resume-host'
    `, { plugins: [remoteHostElectronStub()], external: ['@modelcontextprotocol/*'] })
    const history = (await M.readSessionMessages(file)).messages
    const sent = [], errors = [], refreshes = []
    let tokenStatus = 200
    M.net.fetch = async (url, init) => {
      if (url.endsWith('/oauth/token')) {
        refreshes.push(JSON.parse(init.body).refresh_token)
        return tokenStatus === 200
          ? Response.json({ access_token: 'claude-new', refresh_token: 'claude-new-refresh', expires_in: 28800 })
          : new Response('{}', { status: tokenStatus })
      }
      if (url.includes('/oauth/profile')) return Response.json({ account: { uuid: 'u' }, organization: { uuid: 'o' } })
      const access = init.headers.Authorization
      if (access !== 'Bearer claude-new') return new Response('{}', { status: 401 })
      return Response.json({ five_hour: { utilization: 0, resets_at: null }, seven_day: { utilization: 30, resets_at: null } })
    }
    const login = (name) => writeFile(auth, JSON.stringify({ anthropic: { type: 'oauth', access: name, refresh: `${name}-refresh`, expires: Date.now() - 3600_000 } }))
    await login('claude-old')
    const background = makeRunnerAgent({
      state: { sessionId: id, cwd: dir, sessionFile: file, model: { provider: 'anthropic', id: 'm' } },
      async start() { return { ok: true, openedSessionFile: file } },
      async getMessages() { return history },
      async send(prompt, images, mode, scope, generation, task, claim) {
        if (!claim()) return { ok: false }
        sent.push(prompt)
        return { ok: true }
      }
    })
    const foreground = makeRunnerAgent({ state: { sessionId: 'visible', cwd: dir } })
    let first = true
    const registry = new M.RunnerRegistry({ limit: 2, createAgent: () => { if (first) { first = false; return foreground }; return background } })
    M.configureRemoteHost({ runners: () => registry, ac: () => registry.active(), validateCwd: async cwd => ({ ok: true, cwd }), projectIdForCwd: () => undefined,
      pushRunners() {}, sessionChains: { load: async () => {}, representativeOf: () => null, chains: () => [] } })
    await registry.startPrimary(dir)
    await writeFile(disk, JSON.stringify({ version: 1, waits: [{ sessionId: id, provider: 'anthropic', errorAt, manual: false, armedAt: errorAt, attempts: 0, resetAt: Date.now() - 60_000, confirmed: true }] }))
    const host = M.createQuotaHost(disk, () => {}, error => errors.push(String(error)), () => {})
    host.start(true)
    const { service } = host
    const check = async () => { service.wake(); clearTimeout(service.timer); await service.tick() }
    try {
      await check()
      ok(sent.length === 1 && !service.view(id), '等额度期间 Claude 令牌过期，额度重置后仍自动续跑一次', JSON.stringify({ sent, errors, refreshes, waits: service.snapshot() }))
      ok(refreshes.length === 1 && JSON.parse(await readFile(auth, 'utf8')).anthropic.refresh === 'claude-new-refresh', '轮换后的刷新令牌写回 auth.json')
      await login('claude-revoked')
      tokenStatus = 400
      service.arm({ sessionId: id, provider: 'anthropic', errorAt })
      service.waits.get(id).resetAt = errorAt
      service.lastStart = -Infinity
      await check(); await check()
      ok(sent.length === 1 && service.view(id) && refreshes.length === 2, '登录已失效时继续等，不每分钟重复刷新', JSON.stringify({ sent, refreshes }))
    } finally {
      service.stop(); await registry.stopAll()
    }
  })
})
