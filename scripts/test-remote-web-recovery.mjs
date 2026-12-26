import './lib/test-isolate.mjs'
import { runSuite } from './lib/test-suite.mjs'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { parseHTML } from 'linkedom'

await runSuite(import.meta.url, async (ok, compile) => {
  const { Composer } = await compile('src/web-remote/src/components/Composer.tsx', {
    packages: 'external', jsx: 'automatic', alias: {
      '@icons': `${process.cwd()}/src/renderer/src/ui/icons.tsx`, '@shared': `${process.cwd()}/src/shared`
    }
  })
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>')
  Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} disconnect() {} } })
  const root = createRoot(document.getElementById('root'))
  const sent = []
  let resolveSlow
  const slow = new Promise(resolve => { resolveSlow = resolve })
  const recoverSend = async sid => sid === 'slow' ? slow : sid === 's1' ? { text: '未确认的任务' } :
    sid === 'image' ? { text: '分析这张图', attachments: 'image-fingerprint' } : undefined
  const render = (sessionId, answer) => act(async () => root.render(React.createElement(Composer, {
    sessionId, answer, recoverSend, models: [], favorites: [], thinkingLevels: [],
    onSend: async text => { sent.push(text); return true }
  })))
  const input = () => document.querySelector('textarea').value
  try {
    await render('image')
    ok(input() === '分析这张图' && document.querySelector('[data-testid="remote-composer-send"]').disabled, '带图消息恢复后不能误发成纯文本')
    await render('slow')
    await render('s1')
    await act(async () => resolveSlow({ text: '不属于当前会话' }))
    ok(input() === '未确认的任务' && !sent.length && document.querySelector('[role="alert"]'), '回执迟到不串会话，恢复的草稿带提示且不自动发送')
    await render('s1', { id: 'q1', onSubmit: async () => true })
    ok(input() === '', '待确认消息不能填进问题回答框')
    await render('s1')
    await act(async () => document.querySelector('[data-testid="remote-composer-send"]').click())
    ok(sent.length === 1 && input() === '' && !document.querySelector('[role="alert"]'), '用户手动重试后清空已确认草稿和提示')
    const { SidePanel } = await compile('src/web-remote/src/components/SidePanel.tsx', {
      packages: 'external', jsx: 'automatic', alias: {
        '@icons': `${process.cwd()}/src/renderer/src/ui/icons.tsx`, '@shared': `${process.cwd()}/src/shared`, '@coss': `${process.cwd()}/src/renderer/src/ui-coss`
      }
    })
    const connections = ['host-a', 'host-b'].map(id => ({ id, computerName: id, relay: {} }))
    const switches = []
    await act(async () => root.render(React.createElement(SidePanel, {
      tab: 'settings', connection: connections[0], connections,
      client: { connection: connections[0], preferences: async () => null },
      onSwitchConnection: id => switches.push(id)
    })))
    const choose = id => act(async () => [...document.querySelectorAll('button')].find(button => button.textContent === id).click())
    await choose('host-a')
    await choose('host-b')
    ok(switches.join() === 'host-b', '重复选择当前电脑不触发清空历史的切换，其他电脑仍可选', switches.join())
  } finally { await act(async () => root.unmount()) }
})
