;(async () => {
  const out = []
  const probe = window.__yanProbe
  const { wait: sleep } = probe
  const ok = probe.checkIndented(out)

  const store = window.__yanStore
  if (!store) {
    out.push('  ✗ 拿不到 window.__yanStore')
    return out.join('\n')
  }
  const push = (m) => store.getState().applyPush(m)
  const msg = (id) => store.getState().messages.find((x) => x.id === id)
  const callOf = (id) => msg(id)?.toolCalls?.[0]
  const flushNow = () => {
    push({ ch: 'artifact', payload: { messageId: 'dl-flush', artifact: { id: 'dl-flush' } } })
    return sleep(30)
  }

  try {
    out.push('=== 增量推送：文本 ===')
    push({ ch: 'msg-add', payload: { id: 'dl-text', role: 'assistant', text: '', timestamp: Date.now() } })
    for (const chunk of ['你好', '，世界', '！']) {
      push({ ch: 'msg-update', payload: { id: 'dl-text', patch: { textDelta: chunk } } })
    }
    out.push('  （msg-update 按帧合并：断言前先让这一帧落地，不假设 applyPush 同步生效）')
    await flushNow()
    ok(msg('dl-text')?.text === '你好，世界！', `textDelta 拼接正确：${JSON.stringify(msg('dl-text')?.text)}`)

    push({ ch: 'msg-update', payload: { id: 'dl-text', patch: { thinkingDelta: '先' } } })
    push({ ch: 'msg-update', payload: { id: 'dl-text', patch: { thinkingDelta: '想一想' } } })
    await flushNow()
    ok(msg('dl-text')?.thinking === '先想一想', `thinkingDelta 拼接正确：${JSON.stringify(msg('dl-text')?.thinking)}`)

    out.push('')
    out.push('=== 增量推送：工具输出 ===')
    push({ ch: 'msg-add', payload: { id: 'dl-tool', role: 'assistant', text: '', timestamp: Date.now() } })
    push({
      ch: 'tool',
      payload: {
        msgId: 'dl-tool',
        call: { id: 'tc1', name: 'bash', args: { command: 'x' }, status: 'running', output: '1\n' }
      }
    })
    push({
      ch: 'tool',
      payload: {
        msgId: 'dl-tool',
        call: { id: 'tc1', name: 'bash', args: { command: 'x' }, status: 'running', output: undefined },
        outputDelta: '2\n'
      }
    })
    push({
      ch: 'tool',
      payload: {
        msgId: 'dl-tool',
        call: { id: 'tc1', name: 'bash', args: { command: 'x' }, status: 'ok', output: undefined },
        outputDelta: '3\n'
      }
    })
    const c = callOf('dl-tool')
    ok(c?.output === '1\n2\n3\n', `outputDelta 追加正确：${JSON.stringify(c?.output)}`)
    ok(c?.status === 'ok', `增量包里的状态也生效：${c?.status}`)

    out.push('')
    out.push('=== 兜底路径 ===')
    push({ ch: 'msg-update', payload: { id: 'dl-text', patch: { text: '最终全文', thinkingLive: false } } })
    await flushNow()
    ok(msg('dl-text')?.text === '最终全文', `全量 patch 覆盖累积结果：${JSON.stringify(msg('dl-text')?.text)}`)

    out.push('')
    out.push('=== 同一帧里增量先到、全量后到 ===')
    push({ ch: 'msg-add', payload: { id: 'dl-race', role: 'assistant', text: '', timestamp: Date.now() } })
    push({ ch: 'msg-update', payload: { id: 'dl-race', patch: { textDelta: '半句' } } })
    push({ ch: 'msg-update', payload: { id: 'dl-race', patch: { text: '服务端给的全量文本。', thinkingLive: false } } })
    await flushNow()
    ok(
      msg('dl-race')?.text === '服务端给的全量文本。',
      `全量文本没有被同帧的增量盖掉：${JSON.stringify(msg('dl-race')?.text)}`
    )

    const before = store.getState().messages.length
    push({ ch: 'msg-update', payload: { id: 'dl-nonexistent', patch: { textDelta: 'x' } } })
    await flushNow()
    ok(store.getState().messages.length === before, '未知 id 不新增消息')

    out.push('')
    out.push('=== 渲染 ===')
    const { messages } = store.getState()
    try {
      store.setState({ messages: [{ id: 'dl-user', role: 'user', text: '图片宽度 @图1', images: [{ mimeType: 'image/png' }], timestamp: Date.now() }, msg('dl-text')] })
      const renderDeadline = Date.now() + 5000
      const assistant = () => document.querySelector('.v3-msg.assistant')
      while (!assistant()?.textContent.includes('最终全文') && Date.now() < renderDeadline) await sleep(100)
      const node = assistant()
      if (!ok(node?.textContent.includes('最终全文'), '拼接后的文本已渲染到界面')) return out.join('\n')

      const missing = document.querySelector('[data-msg-id="dl-user"] .v3-img-missing')
      const badge = missing?.parentElement.querySelector('.v3-user-image-ref')?.getBoundingClientRect()
      const placeholder = missing?.getBoundingClientRect()
      ok(badge?.width && placeholder?.width && (badge.left >= placeholder.right || badge.right <= placeholder.left ||
        badge.bottom <= placeholder.top || badge.top >= placeholder.bottom), '失效图片的编号不遮住缺图提示')

      const text = '![图标|80](./icon.png)\n\n![左|48%](./icon.png) ![右|48%](./icon.png)\n\n![原图](./icon.png) ![保留|auto](./icon.png)'
      push({ ch: 'msg-update', payload: { id: 'dl-text', patch: { text } } })
      await flushNow()
      const deadline = Date.now() + 3000
      while (!node.querySelector('.v3-md-sized') && Date.now() < deadline) await sleep(50)
      const boxes = [...node.querySelectorAll('.v3-md-sized')]
      ok(boxes.length === 3 && boxes[0].offsetWidth === 80, '像素宽度生效，原图和无效后缀不加宽度')
      ok(boxes.slice(1).length === 2 && boxes.slice(1).every(box => Math.abs(box.offsetWidth - box.parentElement.clientWidth * 0.48) < 1)
        && boxes[1].offsetTop === boxes[2].offsetTop, '两张 48% 的图片在同一行')
      ok([...node.querySelectorAll('img.v3-md-image')].map(img => img.alt).join(',') === '图标,左,右,原图,保留|auto', '仅有效宽度从图片描述中剥离')
    } finally {
      store.setState({ messages })
    }
  } catch (error) {
    out.push('  ✗ 探针出错: ' + (error?.message ?? String(error)))
  }

  return out.join('\n')
})()
