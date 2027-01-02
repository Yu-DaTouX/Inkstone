import './lib/test-isolate.mjs'
import { act } from 'react'
import { installReactDom } from './lib/react-dom-fixture.mjs'
import { RENDERER_DEFINES } from './lib/session-test-fixtures.mjs'
import { runSuite } from './lib/test-suite.mjs'

// 切界面语言：直接读 pick()、currentLang() 的地方要和 useT() 同一次渲染就换过来
await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  const { h, mount } = await installReactDom()
  const ui = await compileInline(`
    export { I18nProvider, useI18n } from './src/renderer/src/i18n'
    export { currentLang } from './src/renderer/src/i18n/lang'
    export { pick, joinList } from './src/shared/ui-lang'
  `, { packages: 'external', jsx: 'automatic', define: RENDERER_DEFINES })
  let setLang
  function Probe() {
    const i18n = ui.useI18n()
    setLang = i18n.setLang
    return h('p', null, [i18n.lang, ui.currentLang(), ui.pick('中', 'en'), ui.joinList(['a', 'b', 'c'])].join('|'))
  }
  const view = await mount(h(ui.I18nProvider, null, h(Probe)))
  const shown = async (lang) => { await act(async () => setLang(lang)); return document.querySelector('p').textContent }
  ok(await shown('en-US') === 'en-US|en-US|en|a, b, c', '切到英文：同一次渲染全是英文，列举用英文逗号')
  ok(await shown('zh-CN') === 'zh-CN|zh-CN|中|a、b、c', '切回中文：同一次渲染全是中文，列举用顿号')
  ok(await shown('en-US') === 'en-US|en-US|en|a, b, c', '再切一次仍不慢一步')
  await view.unmount()
})
