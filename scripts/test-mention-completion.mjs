import './lib/test-isolate.mjs'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { parseHTML } from 'linkedom'
import { runSuite } from './lib/test-suite.mjs'
import { installStoreGlobals, RENDERER_DEFINES } from './lib/session-test-fixtures.mjs'

await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  installStoreGlobals()
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>')
  Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const pending = []
  const request = () => new Promise(resolve => pending.push(resolve))
  window.yan = { projectMemory: request, listArtifactLibrary: request }
  const { useCompletion, I18nProvider, useStore } = await compileInline(`
    export { useCompletion } from './src/renderer/src/features/composer/useCompletion'
    export { I18nProvider } from './src/renderer/src/i18n'
    export { useStore } from './src/renderer/src/state/store'
  `, { packages: 'external', jsx: 'automatic', define: RENDERER_DEFINES })
  const root = createRoot(document.getElementById('root'))
  const inserted = []
  let completion
  function Probe({ value }) {
    completion = useCompletion({ value, cursor: value.length, setValue: text => inserted.push(text), placeCursor() {} })
    return null
  }
  const render = value => act(async () => root.render(React.createElement(I18nProvider, null, React.createElement(Probe, { value }))))
  const reply = title => act(async () => pending.shift()({ items: [{ id: title, title, text: title }] }))
  try {
    await render('@memory:old')
    await act(async () => pending.shift()({ items: ['old', 'older'].map(title => ({ id: title, title, text: title })) }))
    ok(completion.atKindRefs[0]?.label === 'old', '已返回的当前查询显示候选')
    await act(async () => { completion.handleKey({ key: 'ArrowDown', preventDefault() {} }) })
    ok(completion.index === 1, '可将高亮移到第二个候选')
    await render('@memory:new')
    ok(completion.atKindRefs.length === 0 && completion.atLoading, '新查询未返回时旧候选立即失效')
    let prevented = false
    await act(async () => { completion.handleKey({ key: 'Enter', preventDefault() { prevented = true } }) })
    ok(prevented && !inserted.length, '加载中回车既不插入旧候选也不提交')
    await reply('new')
    ok(completion.index === 0, '修改查询后高亮回到首项')
    await act(async () => { useStore.setState({ session: { sessionId: 'other', cwd: 'C:/other' } }) })
    ok(!completion.atKindRefs.length && completion.atLoading && pending.length === 1, '同一查询跨项目不能复用旧候选')
    await render('@artifact:report')
    await reply('new')
    ok(completion.atLoading && !completion.atKindRefs.length, '迟到的记忆响应不能覆盖产物补全')
    await act(async () => pending.shift()({ items: [{ artifact: { id: 'missing', filename: 'report-missing' } }, { artifact: { id: 'a', filename: 'report', path: 'C:/other/report' } }] }))
    ok(!completion.atLoading && completion.atKindRefs.length === 1 && completion.atKindRefs[0]?.label === 'report', '当前产物响应正常结束等待')
  } finally { await act(async () => root.unmount()) }
})
