;(async () => {
  const out = ['=== 会话翻译与 Antigravity 中途速度 ===']
  const probe = window.__yanProbe
  const check = probe.checkLines(out, true)
  const store = window.__yanStore
  const until = (fn) => probe.until(fn, 6000)
  if (!check(await until(() => store?.getState().session && store.getState().settings), '隔离会话已就绪')) return out.join('\n')
  const { messages, session, stats, settings } = store.getState()
  const model = { id: 'gemini-4-neon', name: 'Gemini Neon', provider: 'antigravity' }
  const step = (id, thinking, usageTokens) => ({
    id, role: 'assistant', model: 'antigravity/gemini-4-neon', text: '', thinking, thinkingMs: 2300, timestamp: Date.now(),
    toolCalls: [{ id: `${id}-read`, name: 'Read', status: 'ok', args: { path: 'src/a.ts' }, startedAt: 1, endedAt: 2 }],
    generationTiming: { startEvent: 'turn_start', ttftMs: 500, decodeMs: 1000, durationMs: 1500, usageTokens, usageMs: 2000 }
  })
  const user = { id: 'q', role: 'user', text: '检查一下', timestamp: Date.now() }
  const body = () => document.querySelector('.v3-msg.assistant')?.textContent ?? ''
  const speed = () => probe.byTestId('wb-rail-stats')?.querySelector('[data-seg="latest-speed"]')?.textContent ?? ''
  const button = () => probe.byTestId('v3-head-translate')
  try {
    if (!settings.rightPanelOpen) await store.getState().setRightPanelOpen(true)
    const first = step('a1', 'Targeting configuration files to verify message handling logic.', 200)
    store.setState({ stats: null, session: { ...session, model, isStreaming: true, isAgentRunning: true }, messages: [user, first] })
    await until(() => probe.byTestId('wb-rail-stats'))
    probe.byTestId('wb-rail-stats')?.querySelector('.wb-tile-toggle[aria-expanded="false"]')?.click()
    check(await until(() => speed().includes('≈100')), '没有正文的运行中步骤也显示速度', speed())
    store.setState({ messages: [user, first, step('a2', 'Checking the second file for the same pattern.', 600)] })
    check(await until(() => speed().includes('≈200')), '下一步用量到达后速度更新', speed())

    store.setState({
      session: { ...session, model },
      messages: [user, first, { id: 'a3', role: 'assistant', model: 'antigravity/gemini-4-neon', text: 'The build output exists and all checks pass.', thinking: 'Reviewing the result before replying.', thinkingMs: 23000, timestamp: Date.now() }]
    })
    check(await until(() => button() && body().includes('The build output exists')), '标题栏出现翻译按钮，先显示原文')
    button().click()
    check(await until(() => body().includes('构建产物存在，所有检查均通过。') && !body().includes('The build output exists')), '一次点击翻译回复')
    check(button()?.getAttribute('aria-pressed') === 'true', '按钮处于按下状态')
    await probe.wait(2500)
    button().click()
    check(await until(() => body().includes('The build output exists')), '再次点击恢复原文')
    probe.byTestId('v3-turn-fold-toggle')?.click()
    await until(() => probe.byTestId('v3-process-toggle'))
    probe.byTestId('v3-process-toggle')?.click()
    const think = await until(() => probe.byTestId('v3-thinking'))
    if (check(think, '思考行可见')) {
      const row = probe.byTestId('v3-thinking')
      row.querySelector('[data-testid="v3-thinking-toggle"]').click()
      const head = row.querySelector('.ui-collapsible__head')
      const r = head.getBoundingClientRect()
      const t = head.querySelector('.v3-think-translate').getBoundingClientRect()
      check(t.right <= r.right && Math.abs((t.top + t.bottom) / 2 - (r.top + r.bottom) / 2) <= 1, '「译」在思考行内垂直居中', JSON.stringify({ x: r.x, y: r.y, w: r.width, h: r.height }))
      await probe.wait(2500)
    }
  } finally {
    store.setState({ messages, session, stats })
    if (!settings.rightPanelOpen) await store.getState().setRightPanelOpen(false)
  }
  return out.join('\n')
})()
