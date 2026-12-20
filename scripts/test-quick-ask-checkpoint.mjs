import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { importTestBundle } from './lib/test-bundle.mjs'

globalThis.sendFixture = {
  isRestoredReadonly: null, restoredReadonlyMessage: null, pick: null, userMessageSent: null, noteMessageSent: null,
  getSettings: null, reserveWorkspaceMutation: null, captureCheckpoint: null
}
const { registerAgentIpc, submitQuickAsk } = await importTestBundle({
  stdin: {
    contents: `
      export { registerAgentIpc } from './src/main/ipc/agent-ipc'
      export { submitQuickAsk } from './src/main/windows/quick-ask-submit'
    `,
    resolveDir: process.cwd(), loader: 'ts'
  },
  plugins: [{ name: 'send-fixture', setup(b) {
    b.onResolve({ filter: /.*/ }, args => args.importer.endsWith('agent-ipc.ts') && args.path !== '../remote-project' ? { path: args.path, namespace: 'fixture' } : null)
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'module.exports = globalThis.sendFixture' }))
  } }]
})

for (const mode of ['new', 'current', 'global', 'pending', 'busy', 'disabled', 'stale', 'readonly']) {
  let target = { runId: 'r', sessionId: mode === 'pending' ? 'pending:r' : 's', generation: 4, projectId: mode === 'global' ? undefined : 'p' }
  const events = []
  const agent = {
    workingDirectory: 'project', running: true, hasRunningBash: () => false,
    getState: () => ({ sessionId: target.sessionId, isStreaming: mode === 'busy' }),
    noteUserMessage: () => () => {},
    sendQuickAsk: text => agent.send(text),
    send: async (text, images, kind, scope, generation) => {
      events.push(['send', text, generation])
      return { ok: true }
    }
  }
  const registry = {
    agentOf: () => agent, guardExecute: () => ({ ok: true }),
    admitExecute: () => ({ ok: true, token: 1 }), releaseExecute: () => events.push('release')
  }
  Object.assign(globalThis.sendFixture, {
    isRestoredReadonly: () => mode === 'readonly', restoredReadonlyMessage: () => 'readonly',
    pick: zh => zh, userMessageSent: () => {}, noteMessageSent: () => {}, getSettings: async () => ({ checkpointsEnabled: mode !== 'disabled' }),
    reserveWorkspaceMutation: () => () => events.push('unlock'),
    captureCheckpoint: async (...args) => {
      events.push(args)
      if (mode === 'stale') target = { ...target, generation: 5, sessionId: 'new-owner' }
      return { id: 'checkpoint' }
    }
  })
  let registered
  const dispatch = registerAgentIpc({ handle: (name, fn) => { if (name === 'yan:send') registered = fn } }, {
    runners: () => registry, warnSharedCwdOnce() {}, normalizeExpectedRuntime: t => t,
    resolveExpectedTarget: t => t.runId, targetMatchesExpected: (_, t) => t.generation === target.generation,
    pinSendTarget: () => target, pinnedTargetMatches: t => t.generation === target.generation
  })
  assert.equal(dispatch, registered)
  const result = await submitQuickAsk({
    activeRunId: () => 'r', agentOf: () => agent, runtimeOf: () => target,
    start: async () => ({ ok: true }), createSession: async () => ({ ok: true, id: 'r' }),
    sendProject: (text, expected) => dispatch(text, undefined, undefined, expected),
    abandonSession: async () => events.push('abandon')
  }, { prompt: ' hi ', target: mode === 'current' ? 'current' : 'new', projectId: target.projectId })
  const direct = mode === 'global' || mode === 'pending'
  const expected = []
  if (['current', 'new', 'stale'].includes(mode)) expected.push(['project', 's', 'hi'], 'unlock')
  if (mode === 'stale') expected.push('release')
  else if (mode === 'readonly') expected.push('abandon')
  else expected.push(['send', 'hi', direct ? undefined : 4])
  assert.equal(result.ok, !['stale', 'readonly'].includes(mode))
  assert.deepEqual(events, expected, mode)
  console.log('✓', mode)
}
delete globalThis.sendFixture
