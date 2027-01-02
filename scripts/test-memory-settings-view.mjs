import './lib/test-isolate.mjs'
import { act } from 'react'
import { installReactDom } from './lib/react-dom-fixture.mjs'
import { RENDERER_DEFINES } from './lib/session-test-fixtures.mjs'
import { runSuite } from './lib/test-suite.mjs'

// 记忆设置页：侧栏计数跟着处理结果走，日期和单复数跟界面语言，项目显示名字不显示整条路径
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
    export { I18nProvider, useI18n } from './src/renderer/src/i18n'
    export { useStore } from './src/renderer/src/state/store'
  `, { packages: 'external', jsx: 'automatic', define: RENDERER_DEFINES })
  ui.useStore.setState({ settings: { projects: [{ id: 'p1', cwd: '/work/shop' }, { id: 'p2', cwd: '/work/very/deep/blog' }], projectNames: {} }, sessions: [] })
  const counts = []
  const onPending = (count) => counts.push(count)
  let setLang
  const Lang = () => { setLang = ui.useI18n().setLang; return null }
  const page = await mount(h(ui.I18nProvider, null, h(Lang), h(ui.MemorySettings, { onPending })))
  ok(await until(() => all('[data-testid=memory-candidate-item]').length === 2) && counts.at(-1) === 2, '打开时报出待确认条数')
  await click(testid('memory-candidate-dismiss'))
  ok(await until(() => counts.at(-1) === 1), '处理一条，侧栏计数跟着减一')
  candidates = [candidate('c0', 2), candidate('c1', 1), candidate('c2', 3)]
  await click(testid('memory-candidate-dismiss'))
  await until(() => counts.at(-1) === 2)

  const text = () => document.body.textContent
  ok(text().includes('2026/12/31'), '中文界面：日期按中文写')
  await act(async () => setLang('en-US'))
  ok(text().includes('12/31/2026') && !text().includes('2026/12/31'), '英文界面：日期按英文写')
  const origins = all('[data-testid=memory-candidate-item]').map((row) => /From \d+ session(s|\(s\))?/.exec(row.textContent)?.[0])
  ok(origins.join() === 'From 1 session,From 3 sessions', '英文单复数写对，不写 (s)')
  await act(async () => setLang('zh-CN'))
  await click(testid('memory-edit'))
  ok(!!testid('memory-editor') && !testid('memory-editor').textContent.includes('/work/very/deep'), '改记忆：项目显示名字，不显示整条路径')
  await page.unmount()
})
