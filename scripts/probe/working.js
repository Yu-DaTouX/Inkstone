;(async () => {
  const out = []
  const { wait: sleep, query: q } = window.__yanProbe
  const ok = (condition, label, detail = '') => {
    out.push(`  ${condition ? '✓' : '✗'} ${label}${detail ? `  ${detail}` : ''}`)
    return Boolean(condition)
  }
  const store = window.__yanStore
  const working = () => q('[data-testid="v3-turn-activity"][data-kind="run"]:not([data-quiet])')
  const quiet = () => q('[data-testid="v3-turn-activity"][data-quiet]')
  const retrying = () => q('[data-testid="v3-turn-activity"][data-kind="retry"]')
  const stopButton = () => q('[data-testid="composer-v3"] .t3-stop')
  const runningTool = (tool, target) =>
    [q(`.v3-step[data-state="running"][data-tool="${tool}"]`), q('[data-testid="v3-process-toggle"]')]
      .find((el) => (el?.textContent ?? '').includes(target))
  const user = { id: 'working-probe-u', role: 'user', text: '跑一下', timestamp: Date.now() - 3000 }
  const setState = (sessionPatch, assistant) => {
    store.setState({
      session: { ...(store.getState().session ?? {}), sessionId: 'working-probe', isAgentRunning: false, isStreaming: false, ...sessionPatch },
      messages: assistant ? [user, { id: 'working-probe-a', role: 'assistant', text: '', timestamp: Date.now(), ...assistant }] : [user]
    })
  }
  const until = async (check, ms = 3000) => {
    const started = Date.now()
    while (Date.now() - started < ms) {
      if (check()) return true
      await sleep(50)
    }
    return Boolean(check())
  }

  localStorage.setItem('yan.onboarded', '1')
  for (let i = 0; i < 60; i++) {
    if (q('[data-testid="composer-input"]') && store?.getState().settings) break
    await sleep(250)
  }
  const original = { session: store.getState().session, messages: store.getState().messages }
  out.push('=== 工作行：运行中静默显示「进行中」与用时，重试时显示活动行 ===')

  try {
    setState({ isStreaming: true, isAgentRunning: true }, { text: '流式输出' })
    ok(await until(() => !!stopButton()), '正文流时输入框主按钮是「停止」')
    ok(await until(() => quiet()?.dataset.working === 'working' && !working()), '正文流时工作行静默占位（正文已在流出）', quiet()?.textContent ?? '')
    const placeholder = () => q('[data-testid="composer-input"]')?.getAttribute('data-placeholder') ?? ''
    ok(await until(() => placeholder().includes('Ctrl+Q') && !placeholder().includes('Alt+Enter')), '运行中占位只写「Enter 插话 · Ctrl+Q 排队」', placeholder())
    const picker = q('[data-chat-provider-model-picker]')
    ok(!!picker && getComputedStyle(picker).opacity === '1', '运行中模型名保持常态，不变灰', picker ? getComputedStyle(picker).opacity : '')
    const arc = q('[data-testid="composer-v3"] .t3-ctx-meter__arc')
    ok(!arc || (getComputedStyle(arc).animationName === 'none' && getComputedStyle(arc.closest('svg')).animationName === 'none'), '运行中上下文环不转动')

    setState({ isStreaming: false, isAgentRunning: true }, {
      toolCalls: [{ id: 'working-probe', name: 'bash', args: { command: 'echo probe' }, status: 'running' }]
    })
    ok(await until(() => !!quiet() && !working()), '工具执行期间工作行静默占位（运行中的过程行已显示工具）')
    ok(await until(() => !!runningTool('bash', 'echo probe')), '运行中的过程行带真实工具与命令', runningTool('bash', 'echo probe')?.textContent ?? '')

    setState({ isStreaming: false, isAgentRunning: true }, { thinking: '再想想', thinkingLive: true })
    const thinkingText = () => q('[data-testid="v3-thinking"]')?.textContent ?? ''
    ok(await until(() => !quiet() && !working()), '再次思考且有过程段时工作行隐藏（过程行已在显示思考，不重复占位）', quiet()?.textContent ?? '')
    ok(await until(() => thinkingText().includes('思考中')), '过程行写「思考中」', thinkingText())
    ok(await until(() => /\d+s/.test(thinkingText())), '过程行仍带用时', thinkingText())
    ok(await until(() => (q('[data-testid="v3-thinking"]')?.textContent ?? '').includes('再想想')), '思考内容在消息里仍可见', q('[data-testid="v3-thinking"]')?.textContent ?? '')

    setState({ isStreaming: false, isAgentRunning: true, retry: { attempt: 1, maxAttempts: 3, at: Date.now(), delayMs: 30000, error: 'fetch failed: Connect Timeout Error (UND_ERR_CONNECT_TIMEOUT)' } }, { text: '' })
    ok(await until(() => !!retrying()), '重试等待时显示活动行')
    const reason = q('[data-testid="v3-retry-reason"]')
    ok(reason?.textContent.includes('VPN') && reason.title.includes('UND_ERR_CONNECT_TIMEOUT'), '连接超时提示检查 VPN，保留原始错误')
    ok(!!q('[data-testid="v3-stop-retry"]'), '重试时有停止重试按钮')

    setState({ isStreaming: false, isAgentRunning: false, retry: undefined }, { text: '完成' })
    ok(await until(() => !working() && !retrying() && !quiet()), '回合结束后提示消失')
    ok(await until(() => !stopButton()), '回合结束后主按钮不再是「停止」')
  } catch (error) {
    out.push('  探针出错: ' + (error?.message ?? String(error)))
  } finally {
    store.setState(original)
  }

  return out.join('\n')
})()
