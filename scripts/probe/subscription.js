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
    const input = card.querySelector('input[type=time]')
    input.focus()
    input.value = '14:27'
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    check(await until(() => state().settings.subscriptionSchedule?.['openai-codex'].time === '14:27', 3000), '回车保存每日时间')
    const edited = card.querySelector('input[type=time]')
    edited.value = '22:30'
    edited.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    check(edited.value === '14:27' && card.isConnected, 'Esc 放弃修改并保留设置页')
    const toggle = id => q(id).querySelector('[role=switch]').click()
    toggle('notify-reset-anthropic')
    toggle('auto-renew-openai-codex')
    check(await until(() => state().settings.subscriptionSchedule?.['openai-codex'].autoRenew, 3000), '可独立开启 GPT 自动续窗')
    const saved = (await window.yan.getSettings()).subscriptionSchedule
    check(saved?.anthropic.notifyReset && !saved.anthropic.autoRenew && !saved['openai-codex'].notifyReset, 'Claude 只通知，GPT 只续窗')
    check(!saved?.anthropic.enabled && !saved?.['openai-codex'].enabled, '每日请求保持关闭')
    check(saved?.['openai-codex'].time === '14:27', '切换功能后保留已保存的时间')
  } finally {
    await state().patchSettings({ subscriptionSchedule: original })
  }
  return out.join('\n')
})()
