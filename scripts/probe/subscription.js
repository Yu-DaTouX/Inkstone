;(async () => {
  const out = []
  const { byTestId: q, checkLines, until } = window.__yanProbe
  const check = checkLines(out, true)
  const store = window.__yanStore
  const state = () => store.getState()
  if (!check(await until(() => state().settings, 5000), '设置已加载')) return out.join('\n')
  const original = state().settings.subscriptionSchedule
  try {
    state().openSettings('session')
    if (!check(await until(() => q('auto-renew-openai-codex'), 5000), '订阅窗口设置可见')) return out.join('\n')
    const card = document.querySelector('[data-setting-id="session-subscription-schedule"]')
    card.scrollIntoView({ block: 'center', behavior: 'instant' })
    const schedule = () => state().settings.subscriptionSchedule?.['openai-codex']
    const trigger = () => q('daily-time-openai-codex')
    const wheel = () => q('daily-time-openai-codex-wheel')
    const key = (target, name) => target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }))
    const open = async () => {
      trigger().click()
      return until(() => wheel()?.contains(document.activeElement) && document.activeElement.getAttribute('role') === 'spinbutton', 3000)
    }
    if (!check(await open(), '点击时间弹出滚轮，焦点在小时列')) return out.join('\n')
    const columns = [...wheel().querySelectorAll('[role=spinbutton]')]
    check(columns.length === 2 && columns[0].querySelector('[data-selected]').textContent === '08', '24 小时制两列，居中显示当前小时')
    for (const digit of '14') key(columns[0], digit)
    check(await until(() => document.activeElement === columns[1], 1000), '小时填满后跳到分钟列')
    for (const digit of '27') key(columns[1], digit)
    check(await until(() => trigger().textContent === '14:27', 1000), '数字键入即时显示')
    check(schedule()?.time !== '14:27', '关闭前不保存')
    key(columns[1], 'Enter')
    check(await until(() => schedule()?.time === '14:27' && !wheel(), 3000), '回车保存每日时间并收起')
    await open()
    const minute = wheel().querySelectorAll('[role=spinbutton]')[1]
    minute.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true }))
    check(await until(() => trigger().textContent === '14:28', 1000), '鼠标滚轮一格走一分钟')
    key(document.activeElement, 'Escape')
    check(await until(() => !wheel(), 3000) && trigger().textContent === '14:27' && schedule().time === '14:27' && card.isConnected, 'Esc 放弃修改并保留设置页')
    check(!q('subscription-accounts-openai-codex'), '不足两个账号时不显示账号选择')
    const toggle = id => q(id).querySelector('[role=switch]').click()
    toggle('notify-reset-anthropic')
    toggle('auto-renew-openai-codex')
    check(await until(() => state().settings.subscriptionSchedule?.['openai-codex'].autoRenew, 3000), '可独立开启 GPT 自动续窗')
    const saved = (await window.yan.getSettings()).subscriptionSchedule
    check(saved?.anthropic.notifyReset && !saved.anthropic.autoRenew && !saved['openai-codex'].notifyReset, 'Claude 只通知，GPT 只续窗')
    check(!saved?.anthropic.enabled && !saved?.['openai-codex'].enabled, '每日请求保持关闭')
    check(saved?.['openai-codex'].time === '14:27', '切换功能后保留已保存的时间')
    const row = { ...saved['openai-codex'], autoRenew: false, accounts: ['fixture-a', 'fixture-b'] }
    await state().patchSettings({ subscriptionSchedule: { ...saved, 'openai-codex': row } })
    const account = id => document.querySelector(`[data-account="${id}"] [role=checkbox]`)
    await until(() => q('subscription-accounts-openai-codex'), 2000)
    q('subscription-accounts-openai-codex')?.click()
    if (!check(await until(() => account('fixture-a') && account('fixture-b'), 2000), '显示两个已移除的模拟账号')) return out.join('\n')
    const patchSettings = state().patchSettings
    let release
    const held = new Promise(resolve => { release = resolve })
    let writes = 0
    store.setState({ patchSettings: async patch => {
      await held
      await patchSettings(patch)
      writes++
    } })
    try {
      account('fixture-a').click()
      account('fixture-b').click()
      release()
      check(await until(() => writes === 2, 3000) && schedule().accounts.length === 0, '保存未返回时连续移除两个账号，后一次不能恢复前一项')
    } finally {
      release()
      store.setState({ patchSettings })
    }
  } finally {
    await state().patchSettings({ subscriptionSchedule: original })
  }
  return out.join('\n')
})()
