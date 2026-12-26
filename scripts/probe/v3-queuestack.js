;(async () => {
  const out = []
  const { wait, byTestId: q } = window.__yanProbe
  const check = (condition, label, extra = '') => {
    out.push(`  ${condition ? '✓' : '✗'} ${label}${extra ? `  ${extra}` : ''}`)
    return !!condition
  }
  const note = (label) => out.push(`  · ${label}`)
  const until = async (predicate, timeout = 5000) => {
    const end = Date.now() + timeout
    while (Date.now() < end) {
      try {
        if (predicate()) return true
      } catch {}
      await wait(50)
    }
    return false
  }
  const qa = (testId) => [...document.querySelectorAll(`[data-testid="${testId}"]`)]
  const store = window.__yanStore

  const S = '插话：先解释一下'
  const F1 = '排队一：再补一个例子'
  const F2 = '排队二：最后总结'
  const F3 = '排队三：跑类型检查'

  const calls = []
  const opCalls = []
  const readInput = () => window.__yanComposer.text(q('composer-input'))
  const setInput = (text) => window.__yanComposer.set(text, q('composer-input'))
  const image = { mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' }

  try {
    out.push('=== v3 排队消息（隔离探针）===')
    check(
      await until(() => document.documentElement.dataset.ui === 'v3' && q('v3-sidebar'), 8000),
      'v3 外壳已挂载'
    )
    if (!store || !q('v3-sidebar')) throw new Error('v3 外壳或隔离探针 store 不可用')

    try {
      localStorage.setItem('yan.onboarded', '1')
    } catch {}
    const onboarding = document.querySelector('.v3-ob-overlay')
    if (onboarding) {
      onboarding.querySelector('.ui-dialog__close')?.click()
      await until(() => !document.querySelector('.v3-ob-overlay'), 3000)
    }

    store.setState({
      session: { ...store.getState().session, sessionId: store.getState().session?.sessionId || 'queue-probe' },
      queue: {
        steering: [{ id: 's1', text: S, images: [image] }],
        followUp: [
          { id: 'f1', text: F1 },
          { id: 'f2', text: F2 },
          { id: 'f3', text: F3 }
        ]
      },
      steerQueued: async (queueId) => {
        calls.push(queueId)
      },
      applyQueueOp: async (op) => {
        opCalls.push(op)
        return true
      }
    })

    out.push('')
    out.push('--- 1. 位置与折叠 ---')
    check(await until(() => !!q('queue-stack')), '出现排队消息区（queue-stack）')
    const stack = q('queue-stack')
    const composer = q('composer-v3')
    check(!!composer, '输入框 composer-v3 存在')
    if (stack && composer) {
      const form = composer.querySelector('[data-chat-composer-form="true"]')
      const surface = composer.querySelector('[data-chat-composer-surface="true"]')
      check(!!form?.contains(stack) && !!stack.closest('[data-composer-banner-surface="attached"]'), '排队区贴在输入框上沿')
      if (surface) {
        check(!surface.contains(stack), '排队区不在编辑区内部')
        check(stack.getBoundingClientRect().bottom <= surface.getBoundingClientRect().top + 2, '排队区显示在编辑区上方')
      }
      const plan = composer.querySelector('[data-testid="plan-card"]')
      if (plan) check(!!(plan.compareDocumentPosition(stack) & Node.DOCUMENT_POSITION_FOLLOWING), '排队区在计划卡之后')
    }
    check(stack?.dataset.count === '4', '计数记录总条数', `data-count=${stack?.dataset.count}`)
    check(stack?.getAttribute('aria-label') === '4 条待发', `区域可访问名带条数（${stack?.getAttribute('aria-label')}）`)
    const toggle = () => q('queue-toggle')
    check(toggle()?.getAttribute('aria-expanded') === 'false', '多条时默认折叠')
    check((toggle()?.textContent ?? '').includes('展开其余 1 条'), `折叠时按钮提示展开（${(toggle()?.textContent ?? '').trim()}）`)
    check(qa('queue-row').length === 3, `折叠时只渲染三行（实际 ${qa('queue-row').length}）`)

    out.push('')
    out.push('--- 2. 展开后的内容 ---')
    toggle()?.click()
    check(await until(() => qa('queue-row').length === 4), '展开后四条都渲染', `实际 ${qa('queue-row').length}`)
    check(toggle()?.getAttribute('aria-expanded') === 'true', '展开状态写回 aria-expanded')
    check((toggle()?.textContent ?? '').trim() === '收起', '展开后按钮提示收起')
    const text = stack?.textContent ?? ''
    check(text.includes(S) && text.includes(F1) && text.includes(F2) && text.includes(F3), '四条文本都显示出来')
    const rows = qa('queue-row')
    check(rows[0]?.dataset.kind === 'steering' && rows[1]?.dataset.kind === 'followUp', '行按插话 → 排队的顺序排列')
    check(rows[0]?.querySelector('.t3-queue__tag')?.textContent === '这步后插入', '插话行写明送达时机')
    check(rows[1]?.querySelector('.t3-queue__tag')?.textContent === '这轮后发送' && !rows[2]?.querySelector('.t3-queue__tag'), '只有排队第一条写送达时机')
    check(rows.every((row) => row.getBoundingClientRect().height <= 34), '每条只占一行', rows.map((row) => Math.round(row.getBoundingClientRect().height)).join(','))
    check(rows.slice(1).map((row) => row.querySelector('.t3-queue__mark')?.textContent).join() === '1,2,3', '排队行带序号')
    check(!!q('queue-clear-all'), '展开后有「全部清除」')

    out.push('')
    out.push('--- 3. 行操作 ---')
    const steerButtons = qa('queue-steer')
    check(steerButtons.length === 3, `只有排队行有插话按钮（实际 ${steerButtons.length}）`)
    check(!rows[0]?.querySelector('[data-testid="queue-steer"]'), '插话行没有插话按钮')
    check(!!rows[1]?.querySelector('[data-testid="queue-steer"]'), '排队行有插话按钮')
    check(qa('queue-delete').length === 4, '每行都有删除')

    out.push('')
    out.push('--- 4. 插队接线 ---')
    rows[1]?.querySelector('[data-testid="queue-steer"]')?.click()
    check(await until(() => calls.length === 1), '点击插话调用了 steerQueued')
    check(calls[0] === 'f1', `携带稳定 queueId=f1（实际 ${JSON.stringify(calls)}）`)

    out.push('')
    out.push('--- 5. 删除接线 ---')
    qa('queue-delete')[0]?.click()
    check(await until(() => opCalls.some((op) => op.op === 'remove' && op.id === 's1')), '删除走 applyQueueOp remove')

    out.push('')
    out.push('--- 6. 编辑 ---')
    setInput('原来的草稿')
    const draftImage = { ...image, id: 'draft', preview: image.data, name: 'draft.png', size: 68, kind: 'image' }
    store.setState({ attachments: [draftImage] })
    await until(() => readInput() === '原来的草稿')
    qa('queue-edit-start')[1]?.click()
    check(await until(() => q('queue-edit-save') && readInput() === F1), '点排队消息，主输入框预填文本')
    check(!q('queue-edit-input') && !store.getState().attachments.length, '不再显示行内输入框，普通草稿图片隔离')
    setInput('排队一：改过的文本')
    store.setState({ attachments: [{ ...draftImage, id: 'added' }] })
    await until(() => readInput() === '排队一：改过的文本')
    await wait(100)
    q('queue-edit-save')?.click()
    check(await until(() => opCalls.some((op) => op.op === 'edit' && op.id === 'f1' && op.text === '排队一：改过的文本' && op.images?.[0].data === image.data)), '保存排队图文到原 ID')
    check(await until(() => !q('queue-edit-save') && readInput() === '原来的草稿' && store.getState().attachments[0]?.id === 'draft'), '保存后恢复原草稿及图片')
    qa('queue-edit-start')[0]?.click()
    check(await until(() => readInput() === S && store.getState().attachments[0]?.id !== 'draft' && store.getState().attachments[0]?.data === image.data), '插话原图回填主输入框')
    q('queue-edit-cancel')?.click()
    check(await until(() => !q('queue-edit-save') && readInput() === '原来的草稿' && store.getState().attachments[0]?.id === 'draft'), '取消恢复原草稿')
    check(opCalls.filter((op) => op.op === 'edit').length === 1, '取消未提交编辑')
    qa('queue-edit-start')[0]?.click()
    await until(() => readInput() === S)
    store.setState({ attachments: [] })
    await wait(100)
    q('composer-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    check(await until(() => opCalls.some((op) => op.op === 'edit' && op.id === 's1' && op.images?.length === 0)), '回车保存移除图片后的插话，不新增排队消息')

    out.push('')
    await until(() => !q('queue-edit-save') && readInput() === '原来的草稿')
    qa('queue-edit-start')[1]?.click()
    check(await until(() => q('queue-edit-save') && readInput() === F1), '再次进入排队编辑')
    store.setState({ queueRestore: '后台退回的文字' })
    await wait(150)
    check(readInput() === F1, '退回内容不进入正在编辑的排队项')
    q('queue-edit-cancel')?.click()
    check(await until(() => !q('queue-edit-save') && readInput() === '后台退回的文字\n原来的草稿'), '取消编辑后退回文字和原草稿都保留')

    setInput('草稿')
    await until(() => readInput() === '草稿')
    const ime = q('composer-input')
    ime.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    await wait(60)
    store.setState({ queueRestore: '组字期间退回' })
    await wait(120)
    check(readInput() === '草稿', '组字未结束前不替换编辑器文字')
    setInput('草稿完成')
    await wait(60)
    ime.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '完成' }))
    await wait(200)
    check(readInput() === '组字期间退回\n草稿完成' && store.getState().queueRestore === null, '组字上屏后与退回文字合并', JSON.stringify(readInput()))

    out.push('--- 7. 显示位置 ---')
    const laneEl = document.querySelector('.v3-queue-lane')
    const inLane = () => !!laneEl?.contains(q('queue-stack'))
    const attached = () => !!q('queue-stack')?.closest('[data-composer-banner-surface="attached"]')
    if (laneEl) laneEl.style.width = '240px'
    check(await until(inLane), '默认：侧边放得下时排队显示在侧边')
    await store.getState().patchSettings({ queuePlacement: 'above' })
    check(await until(() => attached() && !inLane()), '设为输入框上方后，侧边放得下也贴在输入框上沿')
    await store.getState().patchSettings({ queuePlacement: 'side' })
    check(await until(inLane), '改回侧边立即生效')
    laneEl?.style.removeProperty('width')
    check(await until(attached), '侧边放不下时退回输入框上方')

    out.push('')
    out.push('--- 8. 全部清除 ---')
    q('queue-clear-all')?.click()
    check(await until(() => opCalls.some((op) => op.op === 'clear')), '全部清除走 applyQueueOp clear')
    check(await until(() => [...document.querySelectorAll('.ui-toast')].some((el) => /已清除 4 条排队消息/.test(el.textContent ?? ''))), '清除后有可撤销提示')

    store.setState({ queue: { steering: [], followUp: [] } })
    check(await until(() => !q('queue-stack'), 3000), '清空队列后排队条消失')
    note('证据范围：隔离注入的队列 DOM、折叠/编辑交互与 spy 接线；不代表真实队列投递 / 模型。')
  } catch (error) {
    out.push(`  ✗ 场景异常：${error?.stack ?? error}`)
  }
  try {
    store.setState({ queue: { steering: [], followUp: [] } })
  } catch {}
  return out.join('\n')
})()
