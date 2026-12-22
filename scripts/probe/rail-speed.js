;(async () => {
  const out = ['=== 会话统计：Antigravity 输出速度 ===']
  const probe = window.__yanProbe
  const check = probe.checkLines(out, true)
  const store = window.__yanStore
  const until = (fn) => probe.until(fn, 6000)
  if (!check(await until(() => store?.getState().session && store.getState().settings), '隔离会话已就绪')) return out.join('\n')
  const { messages, session, stats, settings } = store.getState()
  const step = (id, ms, outputContinuous) => ({
    id, role: 'assistant', model: 'antigravity/fixture', text: '字'.repeat(75), timestamp: Date.now(),
    generationTiming: { startEvent: 'turn_start', ttftMs: 100, durationMs: ms + 100, decodeMs: ms, outputDecodeMs: ms, outputContinuous }
  })
  const card = () => probe.byTestId('wb-rail-stats')
  const speed = () => card()?.querySelector('[data-block="speed"]')
  try {
    if (!settings.rightPanelOpen) await store.getState().setRightPanelOpen(true)
    store.setState({
      stats: null,
      messages: [
        { id: 'q', role: 'user', text: '测速', timestamp: Date.now() },
        step('first', 500, true), step('wait', 30000, false), step('last', 500, true)
      ]
    })
    if (!check(await until(card), '侧栏出现会话统计')) return out.join('\n')
    card().querySelector('.wb-tile-toggle[aria-expanded="false"]')?.click()
    check(await until(() => speed()?.querySelector('[data-seg="latest-speed"]')?.textContent.includes('≈150')), '最近均速带估算标记，等待时间不拉低读数')
    const bars = speed()?.querySelectorAll('.ui-minibars__bar[data-tip="1"]')
    check(bars?.length === 2, '两段连续输出对应两根柱，不画等待段', `实际 ${bars?.length} 根`)
  } finally {
    store.setState({ messages, session, stats })
    if (!settings.rightPanelOpen) await store.getState().setRightPanelOpen(false)
  }
  return out.join('\n')
})()
