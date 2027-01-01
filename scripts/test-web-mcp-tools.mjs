import './lib/test-isolate.mjs'
import { runSuite } from './lib/test-suite.mjs'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  const { webTools, readTool, TOOLS } = await compileInline(`
    export { webTools, readTool } from './src/main/web-mcp/tools'
    export { TOOLS } from './src/main/inkstone-mcp/tools'
  `)
  const visible = ['inkstone_overview', 'inkstone_sessions', 'inkstone_history', 'inkstone_progress', 'inkstone_changes']
  assert.deepEqual(webTools.map(t => t.name), visible)
  assert.ok(webTools.every(t => t.annotations.readOnlyHint && t.inputSchema.additionalProperties === false))
  const hidden = { id: 'private', title: 'private', projectId: 'hidden' }
  const session = { id: 's', title: 'allowed', projectId: 'p', parentSessionId: 'private' }
  const calls = []
  const result = data => ({ ok: true, data })
  const host = {
    snapshot: async () => ({ projects: [{ id: 'p', name: 'project' }, { id: 'hidden', name: 'private' }], sessions: [hidden], agent: { runners: [{ sessionId: 'private', running: true }, { sessionId: 's', running: true }] } }),
    sessions: async () => result({ sessions: [hidden, session, { ...hidden, id: 'unassigned', projectId: undefined }] }),
    search: async () => result({ hits: [{ sessionId: 'private', snippet: 'private' }, { sessionId: 's', snippet: 'found' }] }),
    history: async id => { calls.push(id); return result({ session, messages: [{ role: 'assistant', text: 'ok', artifacts: [{ filename: 'private' }] }, { hostNotice: true, text: 'private' }] }) },
    diff: async (id, project) => { calls.push(id); assert.equal(project, 'p'); return result({ files: [{ path: 'a', patch: '+ok' }, { omitted: 'sensitive', path: 'private' }] }) }
  }
  const use = (name, args = {}, projects = ['p']) => readTool(host, new Set(projects), 'inkstone_' + name, args)
  for (const tool of TOOLS) {
    if (visible.includes(tool.name)) continue
    assert.equal((await readTool(host, new Set(['p']), tool.name, { session_id: 's' })).isError, true, tool.name)
  }
  assert.equal((await use('changes', { session_id: 's', subagent_id: 'sub-1' })).isError, true)
  assert.deepEqual(calls, [])
  ok(true, '独立白名单：本机所有其他工具（包括 G2a）直接点名也无法调用，不能借 changes 读取子代理')
  for (const name of ['overview', 'sessions']) {
    const args = name === 'sessions' ? { query: 'found' } : {}
    assert.doesNotMatch(JSON.stringify(await use(name, args, [])), /allowed|private|found/)
    const data = JSON.stringify(await use(name, args))
    assert.match(data, /allowed/)
    assert.doesNotMatch(data, /private|hidden/)
  }
  assert.deepEqual(await use('sessions', { project_id: 'hidden' }), await use('sessions', { project_id: 'absent' }))
  for (const name of ['history', 'progress', 'changes']) {
    const absent = await use(name, { session_id: 'absent' })
    assert.equal(absent.isError, true)
    for (const id of ['private', 'unassigned']) assert.deepEqual(await use(name, { session_id: id }), absent)
    assert.deepEqual(await use(name, { session_id: 's' }, []), absent)
    const data = JSON.stringify(await use(name, { session_id: 's' }))
    assert.match(data, /ok/)
    assert.doesNotMatch(data, /private/)
  }
  assert.deepEqual(calls, ['s', 's', 's'])
  host.history = async () => result({ session: { ...session, projectId: 'hidden' }, messages: [{ text: 'private' }] })
  assert.equal((await use('history', { session_id: 's' })).isError, true)
  ok(true, '按项目过滤总览、搜索、历史、进度、改动；未知与未勾选一致，未命中不读详情，返回前重验归属')
})
