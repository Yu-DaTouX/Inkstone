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
    const choose = id => act(async () => {
      const row = [...document.querySelectorAll('.rw-set-row')].find(item => item.querySelector('span')?.firstChild?.textContent === id)
      ok(row && row.matches('button') === (id !== 'host-a'), '仅其他电脑提供切换按钮：' + id)
      row.click()
    })
    await choose('host-a')
    await choose('host-b')
    ok(switches.join() === 'host-b', '重复选择当前电脑不触发清空历史的切换，其他电脑仍可选', switches.join())
  } finally { await act(async () => root.unmount()) }

  // 没发出的草稿：重开页面还在，发出去或清空后不再回来
  const data = new Map()
  globalThis.localStorage = new Proxy({
    getItem: k => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: k => void data.delete(k)
  }, { ownKeys: () => [...data.keys()], getOwnPropertyDescriptor: (t, k) => data.has(k) ? { enumerable: true, configurable: true, value: data.get(k) } : Reflect.getOwnPropertyDescriptor(t, k) })
  const { RemoteClient } = await compile('src/web-remote/src/api/client.ts', { packages: 'external', alias: { '@shared': `${process.cwd()}/src/shared` } })
  const connection = { id: 'pc', deviceId: 'd', token: 't', relay: { hostKey: 'h', clientKey: 'secret' } }
  const visit = async (steps) => {
    const client = new RemoteClient(connection), view = createRoot(document.getElementById('root'))
    const show = (sessionId, answer, onSend = async () => true) => act(async () => view.render(React.createElement(Composer, {
      sessionId, answer, savedDraft: client.savedDraft.bind(client), onSaveDraft: client.reading.saveDraft.bind(client.reading),
      models: [], favorites: [], thinkingLevels: [], onSend
    })))
    const type = text => act(async () => {
      const box = document.querySelector('textarea'), props = box[Object.keys(box).find(k => k.startsWith('__reactProps'))]
      box.value = text
      props.onChange({ target: box, currentTarget: box })
    })
    const leave = () => act(async () => { window.dispatchEvent(new window.Event('pagehide')) })
    try { await steps({ client, show, type, leave }) } finally { await act(async () => view.unmount()) }
  }
  await visit(async ({ show, type, leave }) => {
    await show('s1'); await type('会话里写了一半')
    await show(null); await type('新任务写了一半')
    await show('s1', { id: 'q1', onSubmit: async () => true }); await type('sk-secret')
    await leave()
  })
  ok(data.size === 2 && ![...data.values()].some(v => v.includes('写了一半')), '只存两份草稿，密文落盘，问题的回答不存')
  await visit(async ({ show, type }) => {
    await show('s1'); const first = input()
    await show(null); const fresh = input()
    await show('s1', { id: 'q1', onSubmit: async () => true }); const reply = input()
    ok(first === '会话里写了一半' && fresh === '新任务写了一半' && reply === '', '重开后各回各的输入框')
    await show(null); await type(''); await show('s1'); await show(null)
    ok(input() === '', '清空后切走再回来不会复活')
    let finish
    await show('s1', undefined, () => new Promise(resolve => { finish = resolve }))
    await act(async () => document.querySelector('[data-testid="remote-composer-send"]').click())
    const during = data.size
    await act(async () => finish(true))
    ok(during === 0 && input() === '', '还没等到结果就已经从本机删掉')
  })
  await visit(async ({ client, show }) => {
    client.reading.saveDraft('s1', '可能已经送到')
    client.outbox.put({ key: 'k', at: Date.now(), sessionId: 's1', text: '可能已经送到' })
    await show('s1')
    ok(input() === '' && client.reading.draft('s1') === undefined, '还在等回执的那句不当成没发过的草稿')
    client.reading.saveDraft('s2', '解除配对前'); client.reading.clear()
    ok(![...data.keys()].some(k => k.startsWith('yan.read.')), '解除配对时一并清掉')
  })
})
