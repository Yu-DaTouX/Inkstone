;(async () => {
  const out = ['=== 自动压缩上限：实际触发值与标题同行 ===']
  const probe = window.__yanProbe
  const { byTestId: q, checkLines, wait } = probe
  const check = checkLines(out, true)
  const until = (fn) => probe.until(fn, 5000)
  const store = window.__yanStore
  if (!check(await until(() => store?.getState().settings && store.getState().session), '隔离会话已就绪')) return out.join('\n')

  const { session, settings, stats } = store.getState()
  const row = () => document.querySelector('[data-setting-id="session-compact-at"]')
  const actual = () => q('v3-ctx-compact-actual')
  const edit = () => q('v3-ctx-compact-edit')
  const setLimit = (autoCompactTokens) => store.getState().patchSettings({ autoCompactTokens })
  try {
    store.getState().openSettings('session')
    if (!check(await until(() => q('v3-context-settings')), '上下文设置已打开')) return out.join('\n')
    await setLimit(400_000)
    store.setState({
      session: { ...session, autoCompactionEnabled: true, model: { ...session.model, provider: 'openai', id: 'gpt-fixture', contextWindow: 500_000 } },
      stats: null
    })
    if (!check(await until(() => edit()?.textContent.trim() === '400k' && !actual()), '400k 低于模型的压缩线时不显示额外提示')) return out.join('\n')
    row()?.scrollIntoView({ block: 'center', behavior: 'instant' })
    const before = row().getBoundingClientRect().height

    await setLimit(600_000)
    if (!check(await until(() => edit()?.textContent.trim() === '600k' && actual()?.textContent.includes('450k')), '设置为 600k 时仍显示实际 450k', actual()?.textContent.trim())) return out.join('\n')
    const note = actual().getBoundingClientRect()
    const label = row().querySelector('.ui-setting-row__label')
    const titleRange = document.createRange()
    titleRange.selectNodeContents(label.firstChild)
    const title = titleRange.getBoundingClientRect()
    const track = q('v3-ctx-compact-track').getBoundingClientRect()
    check(actual().parentElement === label && note.left > title.right && note.top < title.bottom && note.bottom > title.top && note.bottom < track.top, '提示在标题右侧同行、滑轨上方')
    const after = row().getBoundingClientRect().height
    check(Math.abs(before - after) < 1, '提示不增加设置行高度', `${before}px → ${after}px`)
    const thumb = q('v3-ctx-compact-slider').querySelector('input[type="range"]')
    check(thumb?.getAttribute('aria-describedby')?.split(/\s+/).includes(actual().id), '滑块焦点可读到实际触发值')
    await wait(850)
  } catch (error) {
    out.push(`  ✗ 场景异常：${error?.stack ?? error}`)
  } finally {
    store.setState({ session, settings, stats })
  }
  return out.join('\n')
})()
