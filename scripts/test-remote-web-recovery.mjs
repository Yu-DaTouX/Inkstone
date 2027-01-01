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

    // 被明确拒绝：保留原文、解除待确认不再轮询、不自动重发；原图丢失时提示并允许只发文字或重新选图
    {
      let confirmCalls = 0
      const pendingPlain = { key: 'k-plain', at: Date.now(), sessionId: 'rej-plain', text: '被拒绝的纯文本' }
      const pendingImg = { key: 'k-img', at: Date.now(), sessionId: 'rej-img', text: '被拒绝的带图消息', attachments: 'lost-img-digest' }
      const renderRej = (sessionId, confirmSend) => act(async () => root.render(React.createElement(Composer, {
        sessionId,
        recoverSend: async sid => sid === 'rej-plain' ? pendingPlain : sid === 'rej-img' ? pendingImg : undefined,
        confirmSend,
        models: [], favorites: [], thinkingLevels: [],
        onSend: async text => { sent.push(text); return true }
      })))
      const confirm = async () => { confirmCalls++; return 'rejected' }
      await renderRej('rej-plain', confirm)
      ok(input() === '被拒绝的纯文本' && sent.length === 1, '被拒绝的纯文本保留原文且不自动重发')
      const plainAlert = document.querySelector('[role="alert"]')?.textContent ?? ''
      ok(plainAlert && !plainAlert.includes('未确认'), '被拒绝后解除待确认警告', plainAlert)
      // 模拟重连（confirmSend 引用变化）：不应再次轮询已解除待确认的记录
      await renderRej('rej-plain', async () => { confirmCalls++; return 'rejected' })
      ok(confirmCalls === 1, '被拒绝后重连不再重复轮询 session.receipt', confirmCalls)

      confirmCalls = 0
      await renderRej('rej-img', confirm)
      ok(input() === '被拒绝的带图消息' && sent.length === 1, '被拒绝的带图消息保留原文且不自动重发')
      const imgAlert = document.querySelector('[role="alert"]')?.textContent ?? ''
      ok(imgAlert.includes('图片') && !imgAlert.includes('未确认'), '原图已丢失时明确提示图片未保留且不再显示未确认', imgAlert)
      const sendBtn = document.querySelector('[data-testid="remote-composer-send"]')
      ok(!sendBtn.disabled, '被拒绝且原图丢失时允许用户直接只发文字')
      await renderRej('rej-img', async () => { confirmCalls++; return 'rejected' })
      ok(confirmCalls === 1, '带图消息被拒绝后重连不再重复轮询', confirmCalls)
      await act(async () => sendBtn.click())
      ok(sent.at(-1) === '被拒绝的带图消息' && input() === '' && !document.querySelector('[role="alert"]'), '用户手动只发文字可正常发送')
    }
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

    // 第 7 条：纯图片/旧只读队列展示；子代理 canMerge/canDiscard（兼容旧电脑）与后台任务 stopping 按钮控制
    {
      await act(async () => root.render(React.createElement(Composer, {
        sessionId: 'q-img', models: [], favorites: [], thinkingLevels: [],
        queue: {
          steering: ['旧字段应被忽略'],
          followUp: [],
          items: {
            steering: [{ id: 'i1', text: '', images: 2, digest: 'd1' }],
            followUp: [{ id: 'i2', text: '附言', images: 1, digest: 'd2' }]
          }
        },
        onSend: async () => true
      })))
      const texts = [...document.querySelectorAll('.rw-queue-text')].map(el => el.textContent)
      ok(texts[0] === '图片 × 2' && texts[1] === '图片 × 1  附言', '纯图片和图文队列项显示图片数量前缀', texts.join('|'))
      ok(document.querySelectorAll('.rw-queue button').length === 3, '结构化队列保留操作按钮')

      await act(async () => root.render(React.createElement(Composer, {
        sessionId: 'q-legacy', models: [], favorites: [], thinkingLevels: [],
        queue: { steering: ['旧插话'], followUp: ['旧排队'] },
        onSend: async () => true
      })))
      const legacyTexts = [...document.querySelectorAll('.rw-queue-text')].map(el => el.textContent)
      ok(legacyTexts[0] === '旧插话' && legacyTexts[1] === '旧排队' && document.querySelectorAll('.rw-queue button').length === 0,
        '旧只读队列回退显示文本且不提供操作按钮', legacyTexts.join('|'))

      await act(async () => root.render(React.createElement(SidePanel, {
        tab: 'activity', sessionId: 's1', connection: connections[0], connections,
        client: {
          connection: connections[0],
          subagents: async () => ({
            runs: [
              { runId: 'sa-conflict', title: '冲突无补丁', status: 'done', review: 'conflict', canDiscard: true },
              { runId: 'sa-nopatch', title: '待审无补丁', status: 'done', review: 'pending', canDiscard: true },
              { runId: 'sa-legacy', title: '旧版待审', status: 'done', review: 'pending' }
            ]
          }),
          jobs: async () => ({
            jobs: [
              { id: 'j-stopping', command: 'cmd-stopping', state: 'stopping', live: true, startedAt: 1 },
              { id: 'j-running', command: 'cmd-running', state: 'running', live: true, startedAt: 2 },
              { id: 'j-timeout', command: 'cmd-timeout', state: 'timeout', live: true, startedAt: 3 }
            ]
          }),
          workflows: async () => ({ workflows: [] })
        }
      })))
      ok(document.querySelectorAll('button[aria-label^="查看详情："]').length === 3, '三张子 Agent 卡片都有独立的查看详情入口')
      const cardButtons = title => {
        const strong = [...document.querySelectorAll('strong')].find(el => el.textContent === title)
        return [...(strong?.parentElement?.parentElement?.querySelectorAll('button:not(.rw-run-link)') ?? [])].map(b => b.textContent)
      }
      ok(cardButtons('冲突无补丁').join() === '放弃', '冲突无补丁子代理仅显示放弃按钮', cardButtons('冲突无补丁').join())
      ok(cardButtons('待审无补丁').join() === '放弃', '待审无补丁子代理不误显示合并按钮', cardButtons('待审无补丁').join())
      ok(cardButtons('旧版待审').join() === '合并改动,放弃', '旧电脑无 canMerge/canDiscard 时按 review 显示合并和放弃', cardButtons('旧版待审').join())

      const jobHasStop = cmd => {
        const row = [...document.querySelectorAll('.v3w-kv-row')].find(el => el.textContent.includes(cmd))
        return Boolean(row?.querySelector('button'))
      }
      ok(!jobHasStop('cmd-stopping') && jobHasStop('cmd-running') && jobHasStop('cmd-timeout'),
        '后台任务 stopping 隐藏停止按钮，running/timeout 保留停止按钮')
    }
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
    const show = (sessionId, answer, onSend = async () => true, extra = {}) => act(async () => view.render(React.createElement(Composer, {
      sessionId, answer, savedDraft: client.savedDraft.bind(client), onSaveDraft: client.reading.saveDraft.bind(client.reading),
      models: [], favorites: [], thinkingLevels: [], onSend, ...extra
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
  await visit(async ({ client, show, type }) => {
    client.reading.saveDraft('s1', '可能已经送到')
    client.outbox.put({ key: 'k', at: Date.now(), sessionId: 's1', text: '可能已经送到' })
    await show('s1')
    ok(input() === '' && client.reading.draft('s1') === undefined, '还在等回执的那句不当成没发过的草稿')
    client.call = async action => action === 'session.receipt' ? { state: 'rejected' } : {}
    client.outbox.put({ key: 'k-rej', at: Date.now(), sessionId: 's3', text: '刷新后已拒绝', attachments: 'img-hash' })
    const recovered = await client.recoverSend('s3')
    ok(recovered?.rejected === true && !!client.outbox.latest('s3'), 'recoverSend 收到 rejected 时先保留 outbox，等输入框接收后再删')
    let polls = 0
    await show('s3', undefined, async () => true, {
      recoverSend: async () => recovered,
      confirmSend: async () => { polls++; return 'rejected' }
    })
    const alertText = document.querySelector('[role="alert"]')?.textContent ?? ''
    ok(input() === '刷新后已拒绝' && polls === 0 && alertText.includes('图片') && !document.querySelector('[data-testid="remote-composer-send"]').disabled && !client.outbox.latest('s3'),
      'recoverSend 被输入框接收后才删 outbox、不重复轮询，提示原图丢失且允许只发文字', alertText)

    // 第二轮第 4 条：核对期间用户恰好开始打字，不能丢掉被拒绝原文；用户清空新草稿后仍能恢复
    let resolveReceipt
    client.call = async action => action === 'session.receipt' ? new Promise(r => { resolveReceipt = r }) : {}
    client.outbox.put({ key: 'k-race', at: Date.now(), sessionId: 's4', text: '被拒绝的原文' })
    let sentS4 = 0
    await show('s4', undefined, async () => { sentS4++; return true }, {
      recoverSend: client.recoverSend.bind(client),
      confirmSend: client.confirmSend.bind(client)
    })
    await type('用户刚打的新草稿')
    await act(async () => resolveReceipt({ state: 'rejected' }))
    ok(input() === '用户刚打的新草稿' && !!client.outbox.latest('s4') && sentS4 === 0, '核对期间用户开始打字时保留新草稿且不删 outbox')
    client.call = async action => action === 'session.receipt' ? { state: 'rejected' } : {}
    await type('')
    ok(input() === '被拒绝的原文' && !client.outbox.latest('s4') && sentS4 === 0 && !!document.querySelector('[role="alert"]'),
      '用户清空新草稿后恢复被拒绝的原文、不自动重发并清理 outbox')
    client.reading.saveDraft('s2', '解除配对前'); client.reading.clear()
    ok(![...data.keys()].some(k => k.startsWith('yan.read.')), '解除配对时一并清掉')
  })

  // 第二轮第 5 条：带图消息被拒绝并恢复后刷新页面，“原图已丢失”提示保留到发送、清空或重新选图为止
  data.clear()
  await visit(async ({ client, show, leave }) => {
    client.call = async action => action === 'session.receipt' ? { state: 'rejected' } : {}
    client.outbox.put({ key: 'k-lost', at: Date.now(), sessionId: 's5', text: '带图说明', attachments: 'old-digest' })
    await show('s5', undefined, async () => true, {
      recoverSend: client.recoverSend.bind(client),
      confirmSend: client.confirmSend.bind(client)
    })
    ok(input() === '带图说明' && (document.querySelector('[role="alert"]')?.textContent ?? '').includes('图片'), '首次恢复显示原图丢失提示')
    await leave()
  })
  await visit(async ({ client, show, type, leave }) => {
    client.call = async () => ({})
    await show('s5', undefined, async () => true, {
      recoverSend: client.recoverSend.bind(client),
      confirmSend: client.confirmSend.bind(client)
    })
    const afterRefresh = document.querySelector('[role="alert"]')?.textContent ?? ''
    ok(input() === '带图说明' && afterRefresh.includes('图片') && !document.querySelector('[data-testid="remote-composer-send"]').disabled,
      '刷新页面后仍保留原图丢失提示且允许发送', afterRefresh)
    await type('带图说明（改过字）')
    ok((document.querySelector('[role="alert"]')?.textContent ?? '').includes('图片'), '仅改字未清空/未选图/未发送时仍保留原图丢失提示')
    await type('')
    ok(!document.querySelector('[role="alert"]'), '清空草稿后清除原图丢失提示')
    await leave()
  })
  await visit(async ({ client, show }) => {
    client.call = async () => ({})
    await show('s5', undefined, async () => true, {
      recoverSend: client.recoverSend.bind(client),
      confirmSend: client.confirmSend.bind(client)
    })
    ok(input() === '' && !document.querySelector('[role="alert"]'), '清空后再次刷新不会复活原图丢失提示')
  })

  await visit(async ({ show, type }) => {
    const sent = []
    await show('pick-A')
    const file = document.querySelector('input[type="file"]')
    let opened = false
    file.click = () => { opened = true }
    await act(async () => document.querySelector('.t3-attach-btn').click())
    ok(opened, '在 A 打开系统选图器')
    await show('pick-B', undefined, async (text, images) => { sent.push([text, images.length]); return true })
    await type('B 的消息')
    await act(async () => {
      Object.defineProperty(file, 'files', { value: [new File(['only-A'], 'A.png', { type: 'image/png' })] })
      file.dispatchEvent(new window.Event('change', { bubbles: true }))
      await new Promise(resolve => setImmediate(resolve))
    })
    await act(async () => document.querySelector('[data-testid="remote-composer-send"]').click())
    ok(sent.length === 1 && sent[0][0] === 'B 的消息' && sent[0][1] === 0,
      'A 的文件选择回调晚于切换时，B 发送不得携带 A 的图', JSON.stringify(sent))
  })

  data.clear()
  await visit(async ({ client, show, leave }) => {
    client.call = async () => ({ state: 'rejected' })
    client.outbox.put({ key: 'bad-image', at: Date.now(), sessionId: 'bad-image', text: '请看图', attachments: 'lost' })
    await show('bad-image', undefined, undefined, { recoverSend: client.recoverSend.bind(client) })
    const picker = document.querySelector('input[type="file"]')
    const props = picker[Object.keys(picker).find(key => key.startsWith('__reactProps'))]
    const file = new File(['x'], 'lost.png', { type: 'image/png' })
    file.arrayBuffer = async () => { throw new DOMException('File unavailable', 'NotReadableError') }
    await act(async () => props.onChange({ target: { files: [file] } }))
    ok(!document.querySelector('.rw-thumb') && document.querySelector('[role="alert"]'), '替换图片读取失败，未添加图片')
    await leave()
  })
  await visit(async ({ show }) => {
    await show('bad-image')
    ok(input() === '请看图' && document.querySelector('[role="alert"]')?.textContent.includes('图片'),
      '替换图片全部读取失败，重开后仍需提示原图片缺失')
  })

  // 第二轮第 6 条：核对回执期间用户主动换图，应按新消息处理（不再被 expectedImages 锁死），并且也能清除原图丢失提示
  data.clear()
  await visit(async ({ client, show }) => {
    const pickImage = async () => {
      const file = document.querySelector('input[type="file"]')
      await act(async () => {
        file[Object.keys(file).find(k => k.startsWith('__reactProps'))].onChange({
          target: { files: [new File(['new-png'], 'x.png', { type: 'image/png' })], value: '' }
        })
        await new Promise(r => setImmediate(r))
      })
    }
    const pendingCheck = Promise.withResolvers()
    let polls = 0
    const sentReplaced = []
    client.call = async (action, args) => {
      if (action === 'session.receipt') return ++polls === 1 ? { state: 'pending' } : pendingCheck.promise
      if (action === 'session.send') sentReplaced.push(args)
      return {}
    }
    client.outbox.put({ key: 'k-img-swap', at: Date.now(), sessionId: 's6', text: '带图核对中', attachments: 'old-digest' })
    await show('s6', undefined, async (text, images) => { await client.send('s6', text, images); return true }, {
      recoverSend: client.recoverSend.bind(client),
      confirmSend: client.confirmSend.bind(client)
    })
    ok(document.querySelector('[data-testid="remote-composer-send"]').disabled, '核对中未选图时发送按钮禁用')
    await pickImage()
    await act(async () => pendingCheck.resolve({ state: 'rejected' }))
    ok(
      document.querySelectorAll('.rw-thumb').length === 1 &&
      !document.querySelector('[role="alert"]') &&
      !document.querySelector('[data-testid="remote-composer-send"]').disabled,
      '核对回执期间用户主动换图后解除 expectedImages 锁定，按新消息可发送'
    )
    await act(async () => document.querySelector('[data-testid="remote-composer-send"]').click())
    ok(sentReplaced.length === 1 && sentReplaced[0].text === '带图核对中' && sentReplaced[0].images?.length === 1, '换图后点击发送正常作为新消息发出')
  })

  data.clear()
  await visit(async ({ client, show }) => {
    client.outbox.put({ key: 'full', at: Date.now(), sessionId: 'full', text: '不能丢的原文' })
    client.call = async () => ({ state: 'rejected' })
    const write = localStorage.setItem
    try {
      localStorage.setItem = () => { throw new DOMException('Storage full', 'QuotaExceededError') }
      await show('full', undefined, undefined, { recoverSend: client.recoverSend.bind(client) })
      ok(input() === '不能丢的原文', '本机写满时输入框已接收被拒原文')
    } finally {
      localStorage.setItem = write
    }
  })
  await visit(async ({ client, show }) => {
    client.call = async () => ({ state: 'rejected' })
    await show('full', undefined, undefined, { recoverSend: client.recoverSend.bind(client) })
    ok(input() === '不能丢的原文', '本机写草稿失败时不能删除唯一能跨页面恢复的发件箱记录', input())
  })

  // 第三轮第 2 条：恢复被拒绝草稿时先同步落盘（onSaveDraft）再删 outbox；无 onSaveDraft 时不删；savedDraft 不误删刚存的被拒草稿
  data.clear()
  await visit(async ({ client, show }) => {
    const order = []
    client.call = async action => action === 'session.receipt' ? { state: 'rejected' } : {}
    client.outbox.put({ key: 'k-dur', at: Date.now(), sessionId: 's7', text: '绝不能丢的被拒原文' })
    const origSave = client.reading.saveDraft.bind(client.reading)
    const origRemove = client.outbox.remove.bind(client.outbox)
    let savedDuringWindow
    client.outbox.remove = key => {
      order.push('remove')
      // 删发件箱前本机草稿必须已经存好，且此时调用 savedDraft 不能因为同一句还在发件箱就把它删掉
      savedDuringWindow = client.savedDraft('s7')
      return origRemove(key)
    }
    await show('s7', undefined, async () => true, {
      recoverSend: client.recoverSend.bind(client),
      confirmSend: client.confirmSend.bind(client),
      onSaveDraft: (sid, val) => {
        if (sid === 's7' && val) order.push('save')
        return origSave(sid, val)
      }
    })
    ok(order.join() === 'save,remove', '被拒草稿必须先写本机存储再删发件箱', order.join())
    ok(savedDuringWindow?.text === '绝不能丢的被拒原文' && client.reading.draft('s7') === '绝不能丢的被拒原文',
      '发件箱尚在期间调用 savedDraft 不能把刚存的被拒草稿删掉')
    ok(!client.outbox.latest('s7'), '落盘完成后发件箱记录被删除')
    // 不触发 pagehide、不等 300ms 直接销毁页面（模拟系统强杀），重开后仍可恢复
  })
  await visit(async ({ client, show }) => {
    client.call = async () => ({})
    await show('s7', undefined, async () => true, {
      recoverSend: client.recoverSend.bind(client),
      confirmSend: client.confirmSend.bind(client)
    })
    ok(input() === '绝不能丢的被拒原文', '300ms 内页面被强杀重开后被拒原文仍在')
  })
  data.clear()
  await visit(async ({ client, show }) => {
    client.call = async action => action === 'session.receipt' ? { state: 'rejected' } : {}
    client.outbox.put({ key: 'k-nosave', at: Date.now(), sessionId: 's8', text: '无持久化不删发件箱' })
    await show('s8', undefined, async () => true, {
      onSaveDraft: undefined,
      recoverSend: client.recoverSend.bind(client),
      confirmSend: client.confirmSend.bind(client)
    })
    ok(input() === '无持久化不删发件箱' && !!client.outbox.latest('s8'), '没有 onSaveDraft 时不删除发件箱记录')
  })

  data.clear()
  await visit(async ({ client, show }) => {
    client.outbox.put({ key: 'late', at: Date.now(), sessionId: 'late', text: '稍后才被拒绝的原文' })
    let polls = 0
    client.call = async () => ({ state: ++polls === 1 ? 'pending' : 'rejected' })
    await show('late', undefined, undefined, {
      recoverSend: client.recoverSend.bind(client), confirmSend: client.confirmSend.bind(client)
    })
    ok(polls === 2 && input() === '稍后才被拒绝的原文', '先待确认再拒绝，原文在输入框中')
    // 不触发 pagehide，模拟系统在防抖写入前回收页面。
  })
  await visit(async ({ client, show }) => {
    client.call = async () => ({ state: 'rejected' })
    await show('late', undefined, undefined, { recoverSend: client.recoverSend.bind(client) })
    ok(input() === '稍后才被拒绝的原文', '二次核对才收到拒绝，立即重开也应能恢复原文', input())
  })
})
