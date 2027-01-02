import './lib/test-isolate.mjs'
import { installReactDom } from './lib/react-dom-fixture.mjs'
import { RENDERER_DEFINES } from './lib/session-test-fixtures.mjs'
import { runSuite } from './lib/test-suite.mjs'

// 记忆设置页：侧栏计数跟着处理结果走
await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  const at = new Date(2026, 11, 31, 12).getTime()
  const item = { id: 'm1', version: 1, text: '改完先跑测试', title: '', anchors: [], category: 'project', scope: 'project', projectId: 'p1', provenance: 'manual', pinned: false, updatedAt: at, sessionId: '', sourceCwd: '/work/shop', sources: [] }
  const candidate = (id, sessionCount) => ({ id, text: `习惯 ${id}`, category: 'workflow', scope: 'global', reason: 'organized', sessionCount, evidence: [], createdAt: at, expiresAt: at })
  let candidates = [candidate('c1', 1), candidate('c2', 3)]
  const view = () => ({ enabled: true, items: [item], candidates, archived: [{ id: 'a1', text: '旧习惯', reason: 'forgotten', archivedAt: at }], revision: 1, pending: candidates.length, readOnly: false })
  const { h, mount, click, until, all, testid } = await installReactDom({
    projectMemory: async (change) => { if (change?.candidateId || change?.id) candidates = candidates.slice(1); return view() }
  })
  const ui = await compileInline(`
    export { MemorySettings } from './src/renderer/src/features/settings/projects/ProjectMemorySettings'
    export { I18nProvider } from './src/renderer/src/i18n'
    export { useStore } from './src/renderer/src/state/store'
  `, { packages: 'external', jsx: 'automatic', define: RENDERER_DEFINES })
  ui.useStore.setState({ settings: { projects: [{ id: 'p1', cwd: '/work/shop' }, { id: 'p2', cwd: '/work/very/deep/blog' }], projectNames: {} }, sessions: [] })
  const counts = []
  const onPending = (count) => counts.push(count)
  const page = await mount(h(ui.I18nProvider, null, h(ui.MemorySettings, { onPending })))
  ok(await until(() => all('[data-testid=memory-candidate-item]').length === 2) && counts.at(-1) === 2, '打开时报出待确认条数')
  await click(testid('memory-candidate-dismiss'))
  ok(await until(() => counts.at(-1) === 1), '处理一条，侧栏计数跟着减一')
  await page.unmount()
})
