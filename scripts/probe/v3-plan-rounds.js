;(async () => {
  const out = ['=== 待办清单：下一轮未更新时自动隐藏 ===']
  const probe = window.__yanProbe
  const { wait, byTestId: q, checkLines } = probe
  const until = (predicate) => probe.until(predicate, 5000)
  const check = checkLines(out)
  const store = window.__yanStore
  if (!check(await until(() => q('composer-input') && store?.getState().settings), '隔离渲染器已就绪')) return out.join('\n')

  const { session, settings, messages, todos, todoHistory } = store.getState()
  const original = { session, settings, messages, todos, todoHistory }
  const message = (i, role, text) => ({ id: `plan-probe-${i}`, role, text, timestamp: Date.now() + i })
  const firstRound = [message(1, 'user', '任务一'), message(2, 'assistant', '等待确认')]
  const secondRound = [...firstRound, message(3, 'user', '任务二'), message(4, 'assistant', '回复')]
  const firstPlan = [{ text: '已完成', done: true }, { text: '待确认', done: false }]
  const nextPlan = [{ text: '新任务', done: false }]
  const probeSession = { ...session, sessionId: session?.sessionId || 'plan-probe', isAgentRunning: false, isStreaming: false }
  const history = (round, plan) => [{ id: `plan-snapshot-${round}`, round, todos: plan }]

  try {
    for (const [inStream, testId, label] of [
      [true, 'v3-stream-plan', '消息流'],
      [false, 'plan-card', '输入框']
    ]) {
      store.setState({
        session: probeSession,
        settings: { ...settings, streamPlanCard: inStream },
        messages: firstRound,
        todos: firstPlan,
        todoHistory: history(1, firstPlan)
      })
      check(await until(() => !!q(testId)), `${label}：同轮结束后仍显示未完成清单`)
      store.setState({ messages: secondRound.slice(0, -1), session: { ...probeSession, isAgentRunning: true } })
      check(await until(() => !q(testId)), `${label}：发出下一条消息后，未更新的旧清单隐藏`)
      store.setState({ messages: secondRound, session: probeSession })
      await wait(150)
      check(!q(testId) && store.getState().todos === firstPlan, `${label}：下一轮回复后不复现旧卡，待办数据未清空`)
      store.setState({ todos: nextPlan, todoHistory: [...history(1, firstPlan), ...history(2, nextPlan)] })
      check(await until(() => !!q(testId)), `${label}：本轮有计划更新时重新显示`)
    }
  } catch (error) {
    out.push(`  ✗ 场景异常：${error?.stack ?? error}`)
  } finally {
    store.setState(original)
  }
  return out.join('\n')
})()
