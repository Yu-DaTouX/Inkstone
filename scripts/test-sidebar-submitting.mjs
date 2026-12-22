import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} }
  globalThis.window ??= { localStorage: globalThis.localStorage, addEventListener: () => {}, removeEventListener: () => {} }
  const { activeThreadKeyOf, submittingRuns, withUnlistedRuns, buildSidebarSections } = await compile('', {
    stdin: {
      contents: `
        export { activeThreadKeyOf, submittingRuns, withUnlistedRuns } from './src/renderer/src/t3/adapters/sidebar/threads'
        export { buildSidebarSections } from './src/renderer/src/t3/adapters/sidebar/sections'
      `,
      resolveDir: process.cwd(),
      loader: 'ts'
    },
    loader: { '.css': 'empty', '.svg': 'text', '.png': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl' }
  })
  const now = Date.now()
  const cwd = 'E:/worktrees/Inkstone-20261222-1'
  const owners = [{ sessionId: 's1', sessionFile: 'E:/s/s1.jsonl', projectId: 'p1', isolationBranch: 'Inkstone/1', cwd }]
  const submission = { identity: { draftKey: 's1', sessionId: 's1', runId: 'r1' }, message: { id: 'm1', role: 'user', text: '几个问题\n第二行', timestamp: now }, previousIds: [] }
  const projects = [{ id: 'p1', name: 'Inkstone', cwd: 'E:/inkstone' }]
  const sectionsOf = (runs) => buildSidebarSections({ sessions: withUnlistedRuns([], runs, undefined, owners), runs, projects, projectNames: {}, titles: {}, manualTitles: {}, now })

  const pending = submittingRuns([submission], [], [], owners)
  const [row] = sectionsOf(pending).working
  ok(row?.title === '几个问题', '发送中、运行未开始时左栏就有运行中的一行')
  ok(row.projectId === 'p1' && row.projectDisplayName === 'Inkstone' && row.branch === 'Inkstone/1', '工作树会话归到所属项目，不用目录名')

  const live = { ...pending[0], runId: 'real', title: '' }
  const [started] = sectionsOf([live]).working
  ok(started?.projectId === 'p1' && started.id === row.id, '真正的运行接手后仍是同一行、同一项目')
  ok(submittingRuns([submission], [], [live], owners).length === 0, '运行开始后不再放占位')
  ok(submittingRuns([submission], [], [{ ...live, phase: { kind: 'done', at: now + 5, seen: true } }], owners).length === 0, '很快就结束的一轮不会又变回运行中')
  ok(submittingRuns([submission], [{ id: 's1' }], [], owners).length === 0, '已在列表里的会话不重复')
  ok(submittingRuns([submission, submission], [], [], owners).length === 1, '同一会话的多条提交只占一行')

  const keyOf = (peekedSessionId, session) => activeThreadKeyOf({ peekedSessionId, peekedPath: peekedSessionId && `E:/s/${peekedSessionId}.jsonl`, session })
  ok(keyOf('s1', null) !== null && keyOf('s1', null) === keyOf(null, { sessionId: 's1' }), '只预览、未激活的会话在左栏同样算当前会话')
  ok(keyOf('s2', { sessionId: 's1' }) === keyOf('s2', null), '预览另一会话时选中跟着预览走')
  ok(keyOf(null, null) === null, '没有会话时不选中任何一行')
})
