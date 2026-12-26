import { runSuite } from './lib/test-suite.mjs'
import { parseHTML } from 'linkedom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

await runSuite(import.meta.url, async (ok, compile) => {
  const stubs = {
    '../../state/store': 'export const useStore = { getState: () => globalThis.suggestFixture.state }',
    '../../ui': "import React from 'react'; export const Button = p => React.createElement('button', { onClick: p.onPress, 'data-testid': p['data-testid'] }, p.children); export const Badge = p => React.createElement('span', null, p.children); export const showToast = message => globalThis.suggestFixture.errors.push(message)",
    '../../ui/Card': "import React from 'react'; export const Card = p => React.createElement('div', null, p.children); export const CardHead = Card; export const CardTitle = Card; export const CardStatus = Card; export const CardActions = p => React.createElement('div', null, p.lead, p.children)",
    './Markdown': 'export const Markdown = () => null',
    './text': 'export const useSessionText = () => key => key',
    './suggested-task.css': ''
  }
  const { SuggestedTaskCards } = await compile('src/renderer/src/features/session/SuggestedTaskCard.tsx', {
    packages: 'external', jsx: 'automatic', plugins: [{ name: 'stubs', setup(build) {
      build.onResolve({ filter: /.*/ }, args => args.path in stubs ? { path: args.path, namespace: 'stub' } : null)
      build.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path }) => ({ contents: stubs[path], resolveDir: process.cwd() }))
    } }]
  })
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>')
  globalThis.window = window
  globalThis.document = window.document
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const cwd = 'C:/fixture/repo'
  const errors = []
  globalThis.suggestFixture = { errors, state: { runners: [{ sessionId: 'source', cwd, projectId: 'p' }], settings: {}, sessionRuntimes: {}, syncRunners: async () => {}, refreshSessions: async () => {} } }
  const created = [], sent = []
  window.yan = {
    git: {},
    newSession: async input => { created.push(input); return { ok: true, runId: 'new', sessionId: 'new' } },
    send: async task => { sent.push(task); return { ok: true } }
  }
  const root = createRoot(document.getElementById('root'))
  const output = JSON.stringify({ ok: true, summary: { kind: 'session-suggest', title: 'Fixture', task: 'Fixture task' } })
  const run = async (id, worktrees) => {
    window.yan.git.worktrees = worktrees
    const tools = [{ id, status: 'ok', args: { command: 'yan session suggest' }, output }]
    await act(async () => root.render(React.createElement(SuggestedTaskCards, { tools, sessionId: 'source', cwd, readOnly: false })))
    await act(async () => document.querySelector('[data-testid="v3-suggest-task-start"]').click())
  }
  try {
    await run('error', async () => ({ ok: false, repoRoot: cwd, error: 'Git worktree list failed' }))
    ok(errors.at(-1) === 'Git worktree list failed' && !created.length && !sent.length, '工作树列表失败时提示原因，不创建会话、不发送任务')
    await run('rejected', async () => { throw new Error('Git IPC failed') })
    ok(errors.at(-1) === 'Git IPC failed' && !created.length && !sent.length, '查询抛错时也不会退回原目录')
    await run('repo', async () => ({ ok: true, repoRoot: cwd, worktrees: [] }))
    ok(created.length === 1 && created[0].worktree === true && sent.length === 1, 'Git 项目仍然请求工作树再发任务')
    await run('plain', async () => ({ ok: false, notRepository: true, repoRoot: '' }))
    ok(created.length === 2 && created[1].cwd === cwd && !created[1].worktree && sent.length === 2, '明确不是 Git 仓库时仍然允许在原目录发任务')
  } finally {
    await act(async () => root.unmount())
    delete globalThis.suggestFixture
  }
})
