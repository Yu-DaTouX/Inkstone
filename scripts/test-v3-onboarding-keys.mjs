import './lib/test-isolate.mjs'
import { installReactDom } from './lib/react-dom-fixture.mjs'
import { RENDERER_DEFINES } from './lib/session-test-fixtures.mjs'
import { runSuite } from './lib/test-suite.mjs'

// 首次启动引导：语言和主题用方向键能选，换一步从头看起
await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  const { h, mount, click, fire, testid } = await installReactDom({ toolchainStatus: async () => ({ git: { ok: true } }), apiKeys: async () => ({}), codexAccounts: async () => [], oauthAccounts: async () => ({}) })
  // 左侧插画一直在请求下一帧，测试里不画
  globalThis.requestAnimationFrame = () => 0
  let focused = document.body
  Object.defineProperty(document, 'activeElement', { configurable: true, get: () => focused })
  window.HTMLElement.prototype.focus = function () { focused = this }
  const ui = await compileInline(`
    export { OnboardingWizard } from './src/renderer/src/features/onboarding/OnboardingWizard'
    export { I18nProvider } from './src/renderer/src/i18n'
    export { useStore } from './src/renderer/src/state/store'
  `, { packages: 'external', jsx: 'automatic', define: RENDERER_DEFINES })
  ui.useStore.setState({ settings: { theme: 'light', lang: 'zh-CN', projects: [], sound: { enabled: true, volume: 0.4 } }, patchSettings: async (patch) => ui.useStore.setState((s) => ({ settings: { ...s.settings, ...patch } })) })
  const view = await mount(h(ui.I18nProvider, null, h(ui.OnboardingWizard, { onClose() {} })))
  const radios = (id) => [...testid(id).closest('[role=radiogroup]').querySelectorAll('[role=radio]')]
  const stops = (id) => radios(id).filter((node) => node.getAttribute('tabindex') === '0').map((node) => node.dataset.testid).join()
  const press = async (key) => { await fire(focused, 'keydown', { key }); return focused.dataset.testid }

  ok(stops('v3-ob-theme-light') === 'v3-ob-theme-light' && stops('v3-ob-lang-zh') === 'v3-ob-lang-zh', 'Tab 每组只停在选中的一项')
  testid('v3-ob-theme-light').focus()
  ok(await press('ArrowRight') === 'v3-ob-theme-dark' && ui.useStore.getState().settings.theme === 'dark', '主题：右方向键换到下一个并选上')
  ok(await press('ArrowLeft') === 'v3-ob-theme-light' && await press('ArrowUp') === 'v3-ob-theme-oled', '主题：往左、往上，到头绕回来')
  ok(stops('v3-ob-theme-light') === 'v3-ob-theme-oled', '主题：Tab 停的位置跟着选中项')
  testid('v3-ob-lang-zh').focus()
  ok(await press('ArrowRight') === 'v3-ob-lang-en' && testid('v3-ob-lang-en').getAttribute('aria-checked') === 'true', '语言：方向键也能换')
  await press('ArrowLeft')

  const body = document.querySelector('.v3-ob-body')
  body.scrollTop = 240
  await click(testid('v3-ob-step-auth'))
  ok(body.scrollTop === 0, '换一步回到顶上，标题看得见')
  await view.unmount()
})
