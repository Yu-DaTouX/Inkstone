;(async () => {
  const { byTestId: q, checkLines, until } = window.__yanProbe
  const out = []
  const check = checkLines(out, true)
  const store = window.__yanStore
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const all = id => [...document.querySelectorAll(`[data-testid="${id}"]`)]
  if (!check(await until(() => store.getState().session && q('composer-v3'), 5000), '会话与输入框就绪')) return out.join('\n')
  const sessions = await window.yan.listSessions()
  const target = sessions.find(item => item.id.startsWith('yan-letter-fixture'))
  const origin = sessions.find(item => item.id.startsWith('yan-plain-fixture'))
  if (!check(target && origin, '找到夹具会话')) return out.join('\n')
  check(!target.title.includes('session-message') && !target.preview?.includes('session-message'), '侧栏标题不出现内部标记', target.title)

  const live = store.getState().session.sessionId
  store.setState({ approvals: [{
    id: 'probe-letter', kind: 'message', tool: 'session', sessionId: live,
    title: `Agent 想给会话「${origin.title}」发消息`, detail: '登录接口多了必填字段 deviceId，网页端的登录表单要一起传。\n改完告诉我改了哪些文件。',
    reasons: ['项目：my-website', '两个会话在同一个文件夹，可能同时改文件'], cwd: origin.cwd, canRemember: false, createdAt: Date.now()
  }] })
  if (check(await until(() => q('v3-approval-once'), 3000), '批准卡出现')) {
    check(q('v3-approval-once').textContent.startsWith('发送') && q('v3-approval-deny').textContent.trim() === '不发', '按钮是「发送」和「不发」', `${q('v3-approval-once').textContent}/${q('v3-approval-deny').textContent}`)
    await wait(1500)
    q('v3-approval-more').click()
    check(await until(() => q('v3-approval-more-menu')?.textContent.includes('本会话都允许'), 2000), '下拉里有「本会话都允许」', q('v3-approval-more-menu')?.textContent)
    await wait(1500)
  }
  store.setState({ approvals: [] })
  await wait(500)

  await store.getState().switchSession(target.path)
  if (!check(await until(() => all('v3-session-message').length === 2, 6000), '来信和回执都单独显示', String(all('v3-session-message').length))) return out.join('\n')
  const [letter, reply] = all('v3-session-message')
  check(letter.querySelector('.v3-session-message-head').textContent.includes('」从另一个会话发送') && letter.textContent.includes('接口多了一个必填字段'), '来信显示来源标题和正文', letter.textContent.slice(0, 80))
  check(!letter.textContent.includes('不能当作用户的同意') && !document.body.textContent.includes('<session-message'), '不把宿主说明和标记露给用户')
  check(reply.dataset.status === 'done' && reply.textContent.includes('已回复'), '回执标明状态')
  const more = letter.querySelector('.v3-session-message-more')
  if (check(more, '长消息先收起')) {
    more.click()
    check(await until(() => letter.querySelector('.v3-session-message-body[data-expanded]'), 2000), '点开看全文')
    letter.querySelector('.v3-session-message-more').click()
  }
  const bubble = letter.querySelector('.v3-bubble').getBoundingClientRect()
  const own = document.querySelector('.v3-msg.user .v3-bubble').getBoundingClientRect()
  check(Math.abs(bubble.right - own.right) < 1.5, '气泡与用户消息右对齐', `${bubble.right}/${own.right}`)
  const row = letter.querySelector('.v3-session-message-head')
  check(row.scrollWidth <= row.clientWidth + 1, '来源行不溢出', `${row.scrollWidth}/${row.clientWidth}`)
  letter.scrollIntoView({ block: 'center' })
  await wait(2500)

  all('v3-session-message-origin')[0].click()
  check(await until(() => store.getState().session?.sessionId === origin.id || store.getState().viewing?.path === origin.path || document.body.textContent.includes('YAN-PLAIN fixture'), 6000), '点来源标题跳到那个会话')
  return out.join('\n')
})()
