;(async () => {
  const { byTestId: q, checkLines, until } = window.__yanProbe
  const out = []
  const check = checkLines(out, true)
  const store = window.__yanStore
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  if (!check(await until(() => store.getState().session && q('composer-v3'), 5000), '输入框就绪')) return out.join('\n')
  const { messages, statuses, send, settings } = store.getState()
  const quote = '要不要只展开有问题的项目，把通过的收成一行？'
  const choices = ['保持现状，五项都展开', '只展开有问题的，通过的收成一行']
  const status = 'pair:' + JSON.stringify({ quote, choices, target: 1 })
  const calls = []
  const bar = () => q('suggested-replies')
  try {
    store.getState().openSettings('session')
    if (!check(await until(() => q('v3-session-advanced'), 3500), '会话高级设置就绪')) return out.join('\n')
    const fold = q('v3-session-advanced')
    if (fold.getAttribute('aria-expanded') !== 'true') fold.click()
    const picker = () => document.querySelector('.suggestion-ink-picker')
    if (!check(await until(() => picker()?.querySelectorAll('input').length === 5, 2000), '提供五种荧光笔颜色')) return out.join('\n')
    await wait(400)
    picker().scrollIntoView({ block: 'center', behavior: 'instant' })
    picker().querySelector('[data-suggestion-ink="purple"]').click()
    check(await until(() => store.getState().settings.suggestionInk === 'purple', 2000), '选中紫色并写回设置')
    if (!document.hidden) await wait(2700)
    store.getState().closeSettings()
    await wait(500)
    store.setState({ send: async text => { calls.push(text); return true }, messages: [
      { id: 'choice-user', role: 'user', text: '把快检结果整理一下，让我一眼就能看到哪里有问题。', timestamp: Date.now() - 5000 },
      { id: 'choice-answer', role: 'assistant', text: `**快检报告已经按严重程度重新排序。**\n\n现在会先列出失败项和警告，每项下面都有原因和修复建议。通过的项目排在最后，方便核对。\n\n还有个细节想听听你的意见。现在五项全部列出，项目多时报告会比较长。${quote}`, timestamp: Date.now() - 1000 }
    ], statuses: { ...statuses, inkstone_prompt_suggestion: status } })
    if (!check(await until(() => bar()?.querySelectorAll('button').length === 2, 3000), '显示两个候选')) return out.join('\n')
    check(!q('v3-decision') && !document.querySelector('.composer-suggestion'), '决策卡与灰字不重复')
    check(await until(() => document.querySelector('.reply-ink path:not(.reply-pointer)'), 2000), '绘制荧光笔')
    await wait(700)
    const source = document.querySelector('[data-choice-source] [data-citation-reply] p:last-child')
    const range = document.createRange()
    range.setStart(source.lastChild, source.lastChild.textContent.indexOf(quote))
    range.setEnd(source.lastChild, source.lastChild.length)
    const rect = Array.from(range.getClientRects()).at(-1)
    source.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: rect.left + 10, clientY: rect.bottom - 10 }))
    await wait(800)
    const ink = document.querySelector('.reply-ink')
    const strokes = ink.querySelectorAll('path:not(.reply-pointer)')
    check(bar().dataset.suggestionInk === 'purple' && getComputedStyle(ink).getPropertyValue('--suggestion-ink').trim() !== '', '高亮和箭头使用已选配色')
    check(Math.abs(strokes[strokes.length - 1].getBoundingClientRect().top - rect.top) < 5, '末行笔迹对齐文字')
    const arrow = ink.querySelector('.reply-pointer')
    check(!!arrow && ink.dataset.hover === 'true' && (document.hidden || getComputedStyle(arrow).opacity === '1'), '悬停高亮时显示箭头')
    const pointsTo = index => {
      const path = bar()?.querySelector('.reply-pointer')
      if (!path) return false
      const start = path.getPointAtLength(0)
      const tip = path.getPointAtLength(path.getTotalLength() - 2 * Math.hypot(12, 4) - Math.hypot(3, 13))
      const x = tip.x + bar().getBoundingClientRect().left
      const button = bar().querySelectorAll('button')[index].getBoundingClientRect()
      const footer = document.querySelector('[data-choice-source] .v3-turn-meta')?.getBoundingClientRect()
      return (index ? start.x < tip.x : start.x > tip.x) && x > button.left && x < button.right && (!footer || path.getBoundingClientRect().top > footer.bottom)
    }
    check(pointsTo(1), '向右弯入第二项且不覆盖回合信息')
    const select = target => store.setState({ statuses: { ...statuses, inkstone_prompt_suggestion: 'pair:' + JSON.stringify({ quote, choices, target }) } })
    select(0)
    check(await until(() => pointsTo(0), 1800), '向左弯入第一项且不覆盖回合信息')
    if (!document.hidden) await wait(2400)
    bar().style.width = '262px'
    await wait(300)
    check(pointsTo(0) && bar().scrollWidth <= bar().clientWidth + 1, '窄栏截断长选项，箭头仍落在左侧按钮')
    bar().style.removeProperty('width')
    select(null)
    check(await until(() => !bar().querySelector('.reply-pointer') && bar().querySelectorAll('button').length === 2, 1500), '无推荐时不画箭头')
    select(1)
    await until(() => pointsTo(1), 1800)
    bar().querySelector('[data-target]').click()
    check(await until(() => !bar() && calls.length === 1 && calls[0] === choices[1], 1200), '只发送所选文本一次')
    store.setState({ statuses })
    await wait(100)
    store.setState({ statuses: { ...statuses, inkstone_prompt_suggestion: status } })
    if (await until(bar, 1500)) bar().querySelector('button').dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))
    check(await until(() => calls.length === 1 && !bar() && q('composer-v3').innerText.includes(choices[0]), 1200), 'Ctrl 点击只填入输入框')
  } finally { store.setState({ messages, statuses, send, settings }) }
  return out.join('\n')
})()
