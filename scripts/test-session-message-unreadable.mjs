import { runSuite } from './lib/test-suite.mjs'
import fs, { appendFile, mkdir, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'

await runSuite(import.meta.url, async (ok, _compile, { tempDir, compileInline, withEnv }) => {
  const root = await tempDir('inkstone-message-unreadable-')
  const sessionsDir = join(root, 'sessions'), dir = join(sessionsDir, '--p--'), file = join(dir, 'b.jsonl')
  const id = 'session-target-b'
  await mkdir(dir, { recursive: true })
  await writeFile(file, JSON.stringify({ type: 'session', version: 3, id, cwd: root, timestamp: '2027-01-01T00:00:00Z' }) + '\n')
  await withEnv({ YAN_SESSIONS_DIR: sessionsDir, YAN_DATA_DIR: join(root, 'yan') }, async () => {
    const M = await compileInline(`
      export { createSessionMessages } from './src/main/session-messages'
      export { listSessions } from './src/main/sessions'
    `, { electron: true, packages: 'external' })
    let opens = 0
    const make = () => M.createSessionMessages({
      live: () => null,
      sessions: () => M.listSessions(Number.MAX_SAFE_INTEGER, []),
      resolve: async () => ({ ok: false, error: '暂时读不到' }),
      open: async () => { opens++; return { ok: false, error: '暂时打不开' } },
      snapshot: async () => ({ ok: false, error: '' }), ask: async () => null, permissionMode: async () => 'danger', antigravityMode: () => undefined,
      grants: () => [], runningSubagents: () => false, projectName: async () => undefined, cwdKey: (cwd) => cwd, manual: true
    })
    const party = (sessionId) => ({ sessionId, title: sessionId })
    const { open } = fs
    const waiting = async (fault) => {
      const { mailbox } = make()
      await mailbox.post({ from: party('session-source-a'), to: party(id), text: '接着做第二步', hop: 1, senderWords: [] })
      fs.open = async (path, ...rest) => {
        if (fault && String(path) === file) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
        return open(path, ...rest)
      }
      syncBuiltinESMExports()
      try {
        mailbox.tick()
        await mailbox.settled()
      } finally {
        fs.open = open
        syncBuiltinESMExports()
      }
      const kept = mailbox.protects(id) && !mailbox.isStopped(id)
      mailbox.dispose()
      return kept
    }
    // 侧栏列过一次，之后对方又写了几条才关掉：缓存的摘要作废，要重新读文件
    await M.listSessions(200, [])
    await appendFile(file, '{"type":"message","id":"m1","parentId":null,"message":{"role":"user","content":"第一步"}}\n')
    ok(await waiting(true), '对方会话文件一时被占用时，排队的消息还留着，不当成对方已删除')
    await fs.rename(file, join(root, 'trashed.jsonl'))
    ok(!await waiting(false), '对方会话确实不在了，照常告诉来源没有送出')
  })
})
