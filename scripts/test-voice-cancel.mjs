import './lib/test-isolate.mjs'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { parseHTML } from 'linkedom'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>')
  Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true })
  let release, starts = 0, closes = 0, stops = 0
  globalThis.openFixture = () => new Promise(resolve => {
    release = () => resolve({ sampleRate: 16000, start: async () => { starts++ }, stop: async () => { closes++ } })
  })
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => { stops++ } }] }) } })
  window.yan = { voice: { status: async () => ({ ready: true }), prepare: async () => ({ ok: true }) } }
  const fixture = {
    name: 'voice-fixture',
    setup(b) {
      b.onResolve({ filter: /\/(voice-capture|ui|icons|store|installed-plugins|i18n)$/ }, () => ({ namespace: 'mock', path: 'voice' }))
      b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ resolveDir: process.cwd(), loader: 'jsx', contents: `
        export const openVoiceCapture = globalThis.openFixture, useVoicePluginInstalled = () => true
        export const useStore = () => null, useT = () => s => s
        export const Mic = () => null, Square = Mic, X = Mic
        export const IconButton = ({ onPress }) => <button onClick={onPress} />
      ` }))
    }
  }
  const { ComposerVoiceButton } = await compile('src/renderer/src/t3/components/chat/ComposerVoiceButton.tsx', { jsx: 'automatic', packages: 'external', plugins: [fixture] })
  const root = createRoot(document.getElementById('root'))
  const render = scope => act(async () => root.render(React.createElement(ComposerVoiceButton, { scope, onText() {} })))
  try {
    await render('A')
    await act(async () => document.querySelector('button').click())
    await render('B')
    await act(async () => release())
    ok(starts === 0 && closes === 1 && stops === 1, '旧录音初始化完成后释放采集器和音轨，不进入新会话')
    await act(async () => document.querySelector('button').click())
    await act(async () => release())
    ok(starts === 1, '新会话仍可正常启动采集')
  } finally { await act(async () => root.unmount()) }
})
