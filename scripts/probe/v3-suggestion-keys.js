;(async () => {
  const out = []
  const { byTestId, checkLines, until } = window.__yanProbe
  const check = checkLines(out, true)
  const store = window.__yanStore
  const { statuses, settings, send } = store.getState()
  const sent = []
  const enter = (repeat = false) => byTestId('composer-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat, bubbles: true, cancelable: true }))
  const keys = () => [...(byTestId('composer-suggestion')?.querySelectorAll('kbd') ?? [])]
  try {
    for (const theme of ['light', 'dark']) {
      store.setState({
        send: async (text) => { sent.push(text); return true },
        settings: { ...settings, theme, themeFollowSystem: false, promptSuggestions: true, sendKey: 'auto' },
        statuses: { ...statuses, inkstone_prompt_suggestion: '合并到 main 吧' }
      })
      check(await until(() => {
        const caps = keys()
        return document.documentElement.dataset.theme === theme && caps.length >= 2 && caps.every((cap) => {
          const style = getComputedStyle(cap)
          return style.backgroundColor !== 'rgba(0, 0, 0, 0)' && style.boxShadow.includes('inset')
        })
      }, 3000), `${theme} 预测回复键帽具有底色和内描边`)
    }
    const editor = byTestId('composer-input')
    const visible = () => {
      const hint = byTestId('composer-suggestion')
      return hint?.textContent.startsWith('合并到 main 吧') && getComputedStyle(hint).color !== 'rgba(0, 0, 0, 0)' && keys().length >= 2
    }
    editor.blur()
    editor.focus()
    editor.click()
    await window.__yanProbe.wait(100)
    check(document.activeElement === editor && visible(), '点击并聚焦空输入框仍保留预测')
    window.__yanComposer.set('我自己写', editor)
    check(await until(() => !byTestId('composer-suggestion'), 3000), '手动输入时隐藏预测')
    window.__yanComposer.set('', editor)
    check(await until(visible, 3000), '清空输入框恢复同一条预测')
    enter()
    const filled = () => window.__yanComposer.text(byTestId('composer-input')) === '合并到 main 吧' && keys().length === 0
    if (!check(await until(filled, 3000) && sent.length === 0, '首次 Enter 只填入预测回复')) return out.join('\n')
    enter(true)
    check(filled() && sent.length === 0, '长按 Enter 不会发送')
    enter()
    check(await until(() => sent.length === 1 && sent[0] === '合并到 main 吧' && !window.__yanComposer.text(byTestId('composer-input')), 3000), '再次按 Enter 只发送一条并清空输入框')
  } finally {
    store.setState({ statuses, settings, send })
  }
  return out.join('\n')
})()
