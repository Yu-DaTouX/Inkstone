import './lib/test-isolate.mjs'
import { runSuite } from './lib/test-suite.mjs'
import { installStoreGlobals, RENDERER_DEFINES, storeWindow } from './lib/session-test-fixtures.mjs'

await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  installStoreGlobals()
  globalThis.window = storeWindow()
  const { applyDeepLink, useStore, useUiV3 } = await compileInline(`
    export { applyDeepLink } from './src/renderer/src/features/deeplink/navigation'
    export { useStore } from './src/renderer/src/state/store'
    export { useUiV3 } from './src/renderer/src/state/ui-v3'
  `, { platform: 'neutral', define: RENDERER_DEFINES })
  useUiV3.setState({ navigate() {} })
  for (const mode of ['current', 'switch', 'peek', 'pending']) {
    let finish
    const session = { sessionId: 'target' }
    useStore.setState({
      session, sessionRuntimes: {}, peekedSessionId: null, peekedPath: null, activeRunnerId: 'run', editorInject: null, queueRestore: null,
      newSession: () => new Promise(resolve => { finish = resolve })
    })
    applyDeepLink({ action: 'new-session', text: '预填内容' })
    if (mode === 'switch') useStore.setState({ session: { sessionId: 'other' }, activeRunnerId: 'other' })
    if (mode === 'peek') useStore.setState({ peekedSessionId: 'other', peekedPath: 'C:/other.jsonl' })
    if (mode === 'pending') useStore.setState({ session: null })
    finish({ ok: true, sessionId: session.sessionId, runId: 'run' })
    await new Promise(resolve => setImmediate(resolve))
    const state = useStore.getState()
    if (mode === 'current' || mode === 'pending') {
      ok(state.editorInject?.text === '预填内容', `仍在目标窗口正常预填：${mode}`)
    } else {
      ok(!state.editorInject && !state.queueRestore, `深链返回时不能写到其他视图：${mode}`)
      ok(state.sessionRuntimes.target?.draft === '预填内容', `切走后保留目标草稿：${mode}`)
    }
  }
})
