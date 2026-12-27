import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { TunnelSession } = await compile('src/main/relay-bridge/tunnel.ts')
  for (const accepted of [true, false]) {
    const pipe = { close() {} }
    let release, opened = 0, sent = 0
    const session = new TunnelSession(pipe, {
      authenticate: () => new Promise(resolve => { release = resolve }),
      onOpen: () => { opened++ }
    })
    session.state = 'auth'
    session.post = () => { sent++ }
    const work = session.auth({ t: 'auth', name: 'fixture' })
    pipe.onclose()
    release(accepted ? { ok: true, client: { name: 'fixture', kind: 'phone' } } : { ok: false, reason: 'fixture' })
    await work
    ok(!opened && !sent && session.state === 'closed', '认证结束前断开，迟到回执既不重新上线也不发帧：' + accepted)
  }
})
