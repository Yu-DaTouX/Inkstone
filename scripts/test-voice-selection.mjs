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
  let settings = { voiceInput: {} }
  let finish
  const status = { download: { state: 'done' }, candidates: [], models: [] }
  window.yan = {
    voice: {
      status: async () => status,
      download: () => new Promise(resolve => { finish = () => resolve({ ok: true }) }),
      pick: async () => { settings = { voiceInput: { model: { kind: 'file', path: 'fixture.bin' } } }; return status }
    },
    patchSettings: async patch => { settings = { ...settings, ...patch } },
    getSettings: async () => settings
  }
  const { useVoiceSetup, I18nProvider } = await compileInline(`
    export { useVoiceSetup } from './src/renderer/src/features/settings/capabilities/VoiceSection'
    export { I18nProvider } from './src/renderer/src/i18n'
  `, { packages: 'external', jsx: 'automatic', define: RENDERER_DEFINES })
  const root = createRoot(document.getElementById('root'))
  let setup
  function Probe() { setup = useVoiceSetup(); return null }
  try {
    await act(async () => root.render(React.createElement(I18nProvider, null, React.createElement(Probe))))
    for (const choice of ['unchanged', 'installed', 'local']) {
      const id = 'download-' + choice
      await act(async () => setup.setPlan({ planId: id, target: { kind: 'model', id } }))
      let work
      await act(async () => { work = setup.confirmDownload() })
      if (choice === 'installed') await act(() => setup.save({ model: { kind: 'catalog', id: 'other' } }))
      if (choice === 'local') await act(() => setup.pick('model'))
      await act(async () => { finish(); await work })
      const model = settings.voiceInput.model
      ok(choice === 'local' ? model.path === 'fixture.bin' : model.id === (choice === 'installed' ? 'other' : id), '下载完成尊重期间的模型选择：' + choice)
    }
  } finally { await act(async () => root.unmount()) }
})
