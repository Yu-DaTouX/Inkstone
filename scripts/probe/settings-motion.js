;(async () => {
  const out = []
  const { byTestId: q, checkLines, until } = window.__yanProbe
  const check = checkLines(out, true)
  const state = window.__yanStore.getState
  const root = document.documentElement
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const key = (target, key, code, ctrlKey = false) => target.dispatchEvent(new KeyboardEvent('keydown', { key, code, ctrlKey, bubbles: true, cancelable: true }))
  if (!check(await until(() => state().settings, 5000), '设置加载')) return out.join('\n')
  state().openSettings('appearance')
  if (!check(await until(() => q('v3-theme'), 5000), '外观页主题预览')) return out.join('\n')
  const search = q('settings-search').querySelector('input')
  await wait(300)
  search.focus()
  if (!document.hasFocus()) search.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, '模型')
  search.dispatchEvent(new Event('input', { bubbles: true }))
  if (!check(await until(() => search.getAttribute('aria-expanded') === 'true' && document.querySelectorAll('.ui-settings-search__result').length > 1, 1500), '输入关键词显示搜索结果')) return out.join('\n')
  const first = search.getAttribute('aria-activedescendant')
  key(search, 'ArrowDown', 'ArrowDown')
  check(await until(() => search.getAttribute('aria-activedescendant') !== first && document.getElementById(search.getAttribute('aria-activedescendant'))?.hasAttribute('data-highlighted'), 1500), '搜索高亮与键盘焦点一致')
  key(search, 'Escape', 'Escape')
  await until(() => search.getAttribute('aria-expanded') === 'false', 1000)
  if (!check(state().settingsOpen && !search.value, 'Esc 清空搜索并保留设置页')) return out.join('\n')
  const nav = q('v3-settings-nav-session')
  nav.click()
  if (!check(await until(() => q('v3-session-advanced'), 5000), '从外观切换到会话')) return out.join('\n')
  check(nav.matches('[aria-current=page], [aria-selected=true]'), '当前导航项与内容一致')
  const fold = q('v3-session-advanced')
  const panel = document.getElementById(fold.getAttribute('aria-controls')).closest('.settings-reveal')
  check(panel.inert && !panel.offsetHeight, '收起时不可聚焦且不占高度')
  // 隐藏的 Electron 窗口可能暂停合成帧；只推进本次折叠的过渡，前台仍走真实时序。
  const toggleFold = async () => {
    const wasInert = panel.inert
    fold.click()
    await until(() => panel.inert !== wasInert, 1500)
    const painted = await Promise.race([
      new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))),
      wait(500).then(() => false)
    ])
    if (!painted) {
      for (const node of [panel, panel.firstElementChild]) {
        for (const animation of node.getAnimations()) if (animation instanceof CSSTransition) animation.finish()
      }
    }
  }
  await toggleFold()
  check(await until(() => !panel.inert && panel.offsetHeight && getComputedStyle(panel.firstElementChild).overflow === 'visible', 2500), '展开完成后解除裁剪')
  await toggleFold()
  if (!check(await until(() => panel.inert && !panel.offsetHeight, 2000), '折叠复位')) {
    out.push(`hidden=${document.hidden} transitions=${panel.getAnimations().map(a => [a.playState, a.currentTime])} inert=${panel.inert} height=${panel.offsetHeight} rows=${getComputedStyle(panel).gridTemplateRows} overflow=${getComputedStyle(panel.firstElementChild).overflow}`)
  }
  const thumb = document.querySelector('.settings-main__col [data-slot="switch-thumb"]')
  const previous = root.getAttribute('data-reduce-motion')
  try {
    root.dataset.reduceMotion = 'true'
    check(thumb && getComputedStyle(thumb).transitionDuration.split(',').every(value => parseFloat(value) < .001), '减少动态效果关闭开关过渡')
  } finally {
    if (previous === null) root.removeAttribute('data-reduce-motion')
    else root.setAttribute('data-reduce-motion', previous)
  }
  check(![...document.querySelectorAll('.settings-main__col, .ui-settings-nav__scroll')].some(el => el.scrollWidth > el.clientWidth + 1), '内容和导航未横向溢出')
  state().closeSettings()
  await until(() => !q('settings-root'), 2500)
  key(window, 'k', 'KeyK', true)
  const active = () => document.querySelector('.cmd-surface [role=option][aria-selected=true]')
  if (check(await until(() => q('v3-command-input') && active(), 4000), '键盘打开命令面板')) {
    const before = active()
    key(q('v3-command-input'), 'ArrowDown', 'ArrowDown')
    check(await until(() => active() && active() !== before, 2000), '方向键移动高亮')
    await wait(250)
    const marked = row => {
      const style = getComputedStyle(row, '::before')
      return style.content !== 'none' && parseFloat(style.width) > 0 && parseFloat(style.height) > 0 && parseFloat(style.opacity) > 0
    }
    check(marked(active()) && !marked(before), '选中标记跟随当前命令')
  }
  return out.join('\n')
})()
