;(async () => {
  const out = []
  const probe = window.__yanProbe
  const { wait, byTestId: q } = probe
  const check = probe.checkLines(out)
  const until = (predicate, timeout = 5000) => probe.until(predicate, timeout)
  const root = document.documentElement
  const checked = () => q('v3-theme')?.querySelector('[aria-checked="true"]')?.dataset.testid ?? ''

  try {
    out.push('=== 外观：主题预览卡片（隔离探针）===')
    check(await until(() => root.dataset.ui === 'v3' && q('v3-sidebar'), 8000), 'v3 外壳已挂载')
    window.location.hash = '#/settings'
    await wait(200)
    window.__yanStore.getState().openSettings('appearance')
    check(await until(() => q('v3-theme'), 8000), '主题卡片组已渲染')
    const cards = [...(q('v3-theme')?.querySelectorAll('[role="radio"]') ?? [])].map((node) => node.dataset.testid)
    check(cards.join() === 'v3-theme-system,v3-theme-light,v3-theme-dark,v3-theme-oled', `四张卡片顺序正确（${cards.join()}）`)
    check(!!q('v3-theme-system')?.querySelector('.tp-half'), '跟随系统卡片为浅深对半预览')

    q('v3-theme-light').click()
    check(await until(() => root.dataset.theme === 'light' && checked() === 'v3-theme-light', 4000), '点浅色：界面变浅且卡片选中')
    await wait(4500)

    q('v3-theme-oled').click()
    check(await until(() => root.dataset.theme === 'dark' && root.dataset.dark === 'oled' && checked() === 'v3-theme-oled', 4000), '点 OLED：深色 + oled')
    await wait(4500)

    q('v3-theme-oled').focus()
    q('v3-theme').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    check(await until(() => root.dataset.dark === 'gray' && checked() === 'v3-theme-dark', 4000), '方向键左移切到深色')
    check(document.activeElement === q('v3-theme-dark'), '焦点跟随到深色卡片')
    await wait(4500)
  } catch (error) {
    out.push(`✗ 异常：${error?.message ?? String(error)}`)
  }
  return out.join('\n')
})()
