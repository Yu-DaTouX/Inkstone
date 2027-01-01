import './lib/test-isolate.mjs'
import { runSuite } from './lib/test-suite.mjs'
import { remoteCall } from './lib/remote-call.mjs'
import { remoteElectronStub } from './lib/electron-test-fixtures.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const host = await compile('src/main/remote-host.ts', { plugins: [remoteElectronStub], external: ['@modelcontextprotocol/*'] })
  const { RemoteServer } = await compile('src/main/remote-server.ts')
  const relayToken = 'test-history-relay-1234567890'
  const run = { id: 'sub-a', parentSessionId: 's-1', task: '检查', status: 'running', transcript: [
    { id: 'a', role: 'user', text: '检查' },
    { id: 'b', role: 'user', text: '【用户追加】\n\n继续' },
    { id: 'c', role: 'assistant', text: 'D:/demo/a.ts 已改完并通过测试', sourceCwd: 'C:/private', images: [{ mimeType: 'image/png', data: 'private' }], toolCalls: [{ id: 't', args: { command: 'cd D:/demo && npm test' }, output: 'x'.repeat(50000) }] }
  ] }
  let reads = 0
  const server = new RemoteServer({ host: '127.0.0.1', port: 0, relayToken,
    devices: { async authenticate(token) { return { id: 'test', kind: token.includes('viewer') ? 'viewer' : 'phone', watchSessionId: 's-1', agent: true } } },
    handlers: { async subagentHistory(session, id, limit, before) { reads++; return host.subagentHistory(session, id, run, limit, before) } }
  })
  const { port } = await server.start()
  const get = (args = {}, token = 'test-phone-token') => remoteCall(`http://127.0.0.1:${port}`, 'subagent.history', { sessionId: 's-1', runId: 'sub-a', limit: 2, ...args }, { token, headers: { 'x-yan-relay': relayToken } })
  try {
    ok((await get({}, 'test-viewer-token')).status === 403 && reads === 0, '旁观设备不能读子 Agent')
    const hidden = await get({ sessionId: 's-2' })
    ok(hidden.status === 404 && hidden.body.code === 'subagent_not_found' && reads === 1, '拒绝跨会话且不误报电脑版本过旧')
    ok((await get({ before: '\n' })).status === 400, '拒绝无效游标')
    const { body } = await get()
    const page = body.data ?? body
    ok(page.total === 3 && page.hasMore && page.nextBefore === 'b' && page.messages[0].text === '继续', '过滤任务、追加前缀并分页', JSON.stringify(body).slice(0, 180))
    ok(!JSON.stringify(page).includes('private') && page.messages[1].toolCalls[0].output.length === 4001, '移除图片正文并限制工具输出')
    ok(page.messages[1].text === 'D:/demo/a.ts 已改完并通过测试' && JSON.stringify(page.messages[1].toolCalls).includes('cd D:/demo && npm test'), '带路径的正文和命令与主会话历史一样完整')
    const first = (await get({ before: 'b' })).body
    ok((first.data ?? first).messages.map(m => m.text).join() === '检查', '首条只展示一次任务')
    run.transcript.push({ id: 'd', role: 'assistant', text: '大'.repeat(2000000) })
    const large = (await get()).body
    ok((large.data ?? large).truncated && Buffer.byteLength(JSON.stringify(large)) < 2000000, '超长消息限制字节')
    run.transcriptOmitted = true
    ok((await get()).status === 410, '记录已清理')
  } finally { await server.stop() }
})
