;(async () => {
  const out = []
  const { byTestId: q, checkLines, until } = window.__yanProbe
  const check = checkLines(out, true)
  const store = window.__yanStore
  if (!check(await until(() => store.getState().session && q('v3-home-title'), 5000), '新会话首页就绪')) return out.join('\n')
  const { runners, session, settings } = store.getState()
  try {
    const other = { ...runners[0], id: 'fixture-other', runId: 'fixture-other', isActive: false, running: true, failed: false, cwd: session.cwd }
    store.setState({ runners: [...runners, other] })
    check(await until(() => q('v3-home-title')?.nextElementSibling === q('v3-home-running') && q('v3-home-running'), 3000), '同目录运行时提示紧跟标题')
    if (check(await until(() => q('v3-home-enable-worktree') && q('composer-worktree'), 3000), 'Git 项目中提供工作树快捷入口')) {
      q('v3-home-enable-worktree').click()
      check(await until(() => !q('v3-home-running') && q('composer-worktree')?.getAttribute('aria-pressed') === 'true', 3000), '快捷开启后原开关选中，提示收起')
      q('composer-worktree').click()
      check(await until(() => q('v3-home-enable-worktree'), 3000), '关闭工作树后恢复快捷提示')
    }
    store.setState({ runners })
    check(await until(() => !q('v3-home-running'), 3000), '任务结束后提示消失')
    store.getState().openSettings('session')
    const card = () => document.querySelector('[data-setting-id="session-subscription-schedule"]')
    if (!check(await until(card, 5000), '会话设置可见订阅定时请求')) return out.join('\n')
    check(['GPT-6 Luna', 'Claude Haiku 5.5'].every((label) => card().textContent.includes(label)), '两个默认订阅模型')
    const input = card().querySelector('input[type=time]')
    input.value = '14:27'
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    check(await until(() => store.getState().settings.subscriptionSchedule?.['openai-codex'].time === '14:27', 3000), '修改时间并保存')
    const saved = (await window.yan.getSettings()).subscriptionSchedule
    if (!saved) out.push('  未保存：' + JSON.stringify(store.getState().notices?.slice(-1)))
    check(saved?.anthropic.time === '08:00' && !saved.anthropic.enabled && !saved['openai-codex'].enabled, '两项独立，默认均不发送')
  } finally {
    store.setState({ runners })
    await store.getState().patchSettings({ subscriptionSchedule: settings.subscriptionSchedule })
  }
  return out.join('\n')
})()
