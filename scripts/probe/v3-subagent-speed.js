;(async () => {
  const out = []
  const { checkLines, until, wait } = window.__yanProbe
  const check = checkLines(out, true)
  const store = window.__yanStore
  const { session, messages, subagents } = store.getState()
  const now = Date.now()
  const sessionId = session?.sessionId || 'speed-session'
  const model = { provider: 'openai-codex', id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra' }
  const runs = [false, true, 'ultrafast', undefined, true].map((fastMode, i) => ({
    id: `sub-speed-${i}`, task: ['检查类型', '核对用量统计', '验证界面布局', '整理测试记录', '复查历史消息'][i],
    parentSessionId: sessionId, parentMessageId: 'speed-answer', cwd: session?.cwd ?? '',
    model: `${model.provider}/${model.id}`, modelPinned: i !== 4, thinkingLevel: 'medium', fastMode,
    isolation: 'controlled-cwd', status: i === 0 ? 'running' : 'done', startedAt: now - 60000 + i,
    endedAt: i ? now : undefined, transcript: [], review: 'none'
  }))
  const card = i => document.querySelector(`.v3-sa-list [data-run-id="${runs[i].id}"]`)
  const bolt = i => card(i)?.querySelector('[data-composer-fast-badge]')
  const visible = el => !!el?.getClientRects().length && el.getBoundingClientRect().width > 0
  try {
    store.setState({
      session: { ...session, sessionId, model, thinkingLevel: 'medium' },
      messages: [
        { id: 'speed-question', role: 'user', text: '并行检查项目', timestamp: now - 62000 },
        { id: 'speed-answer', role: 'assistant', text: '已安排检查。', timestamp: now - 61000 }
      ],
      subagents: runs.slice(0, 3)
    })
    for (const [layout, count] of [['row', 3], ['tile', 5]]) {
      if (count === 5) store.setState({ subagents: runs })
      const ready = await until(() => runs.slice(0, count).every((_, i) => card(i)?.classList.contains(`v3-sa-${layout}`)), 3000)
      if (!check(ready, `${layout} 模式显示 ${count} 个子代理`)) break
      check(!bolt(0), `${layout} 普通模式不显示闪电`)
      check(visible(bolt(1)) && !bolt(1).hasAttribute('data-ultra') && bolt(1).title === '快速', `${layout} 快速模式显示主会话闪电`)
      check(visible(bolt(2)) && bolt(2).hasAttribute('data-ultra') && bolt(2).title === '极速', `${layout} 极速模式保留极速样式和标签`)
      check(card(1).getAttribute('aria-label')?.includes('快速') && card(2).getAttribute('aria-label')?.includes('极速'), `${layout} 卡片读屏标签包含速度`)
      if (layout === 'row') {
        const container = card(1).closest('.v3-subagents')
        for (const width of [440, 320]) {
          container.style.width = `${width}px`
          check(!visible(card(1).querySelector('.v3-sa-model-name')) && visible(bolt(1)) && visible(bolt(2)), `${width}px 下隐藏模型名但保留闪电`)
          check(card(2).scrollWidth <= card(2).clientWidth + 1, `${width}px 卡片不溢出`)
        }
        container.style.removeProperty('width')
      } else {
        check(!bolt(3), '缺失速度的旧记录不显示闪电')
        check(!card(4).querySelector('.v3-sa-model-name') && visible(bolt(4)), '省略同款模型名时仍显示速度')
      }
      await wait(900)
    }
  } finally {
    store.setState({ session, messages, subagents })
  }
  return out.join('\n')
})()
