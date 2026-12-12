export function liveFlows({ boot, openSession, check, env, lib }) {
  async function flowOutbox() {
    const tag = '[会话发件箱]'
    const commands = []
    let compacting = true
    let release
    const delayed = new Promise((resolve) => { release = resolve })
    const ctx = await boot({ desktop: { tweak(handlers, state) {
      state.running = true
      state.current = state.models[1]
      const snapshot = handlers.snapshot
      const command = handlers.command
      handlers.snapshot = async () => {
        const value = await snapshot()
        if (value.agent.runners[0]) value.agent.runners[0].compacting = compacting
        return value
      }
      handlers.command = async (c) => {
        if (c.action === 'send') {
          commands.push(c)
          if (c.text === 'OLD') await delayed
        }
        return command(c)
      }
    } } })
    const { desk, h } = ctx
    const input = () => h.byLabel('消息内容')[0]
    const device = env.nativeModules.InkstoneMobileDevice
    const picker = device.pickImages
    const send = lib.RemoteClient.prototype.send
    try {
      await h.waitFor(() => h.matchLabel(/已连接/).length, tag)
      await openSession(h, '第一个会话')
      await h.typeInto(input(), '先取消')
      await h.pressLabel('发送消息')
      await h.pressLabel('取消待发')
      check(input().__props.editable && input().__props.value === '先取消', tag + '取消后保留可编辑草稿')
      device.pickImages = async () => [{ id: 'photo', mimeType: 'image/png', data: 'iVBORw0KGgo=', width: 1, height: 1 }]
      await h.pressLabel('添加图片')
      await h.waitFor(() => h.byLabel('待发送图片 1').length, tag + '图片待发')
      await h.typeInto(input(), 'A')
      await h.pressLabel(/^发送方式：插话/)
      await h.pressLabel('发送消息')
      check(!input().__props.editable && !commands.length, tag + '压缩期冻结已确认内容')
      // 模拟键盘晚到的 onChangeText：不应修改已确认的发送内容。
      await h.typeInto(input(), 'EDITED')
      await h.pressLabel('返回会话列表')
      await openSession(h, '要删除的会话')
      await h.typeInto(input(), '其他会话')
      compacting = false
      desk.server.publish({ ch: 'state', payload: {}, runtime: { sessionId: 's-1' } })
      await h.waitFor(() => commands.length, tag + '离开页面后按原会话续发')
      check(commands.length === 1 && commands[0].sessionId === 's-1' && commands[0].text === 'A' && commands[0].mode === 'followUp' && commands[0].images?.[0].data === 'iVBORw0KGgo=', tag + '冻结内容、图片、模式和会话')
      check(input().__props.value === '其他会话', tag + '不动前台会话')
      await h.pressLabel('返回会话列表')
      await openSession(h, '第一个会话')
      check(input().__props.value === 'EDITED', tag + '保留新修订')
      check(!h.byLabel('移除图片 1').length, tag + '已送达的照片不附在新草稿上')
      await h.typeInto(input(), 'OLD')
      const submit = h.byLabel('发送消息')[0].__props.onPress
      await h.act(async () => { submit(); submit() })
      await h.waitFor(() => commands.length >= 2, tag + '收到延迟处理的消息')
      await h.pressLabel('返回会话列表')
      await openSession(h, '第一个会话')
      check(!input().__props.editable && !(await h.pressLabel('发送消息')) && commands.length === 2, tag + '双击、返回再进入均不重复提交')
      await h.typeInto(input(), 'NEW')
      release()
      await h.waitFor(() => input().__props.editable, tag + '收到延迟回执')
      check(input().__props.value === 'NEW', tag + '旧回执不能清除新草稿')

      const attempts = []
      lib.RemoteClient.prototype.send = async function (...args) {
        attempts.push(args)
        const result = await send.apply(this, args)
        if (attempts.length === 1) throw new lib.RemoteHttpError(0, '模拟回执丢失')
        return result
      }
      await h.pressLabel('发送消息')
      await h.waitFor(() => h.has('模拟回执丢失'), tag + '首次已处理但未收到回执')
      await h.pressLabel('返回会话列表')
      desk.state.running = false
      desk.server.publish({ ch: 'state', payload: {}, runtime: { sessionId: 's-1' } })
      await openSession(h, '第一个会话')
      await h.waitFor(() => !h.matchLabel(/^发送方式：/).length, tag + '桌面从忙转闲')
      await h.pressLabel('发送消息')
      await h.waitFor(() => input().__props.value === '', tag + '重试成功')
      check(attempts.length === 2 && attempts[0][2] && JSON.stringify(attempts[0]) === JSON.stringify(attempts[1]) && commands.length === 3, tag + '跨页重试沿用原请求键、内容、模式，桌面只执行一次')
    } finally {
      release()
      device.pickImages = picker
      lib.RemoteClient.prototype.send = send
      await ctx.close()
    }
  }

  async function flowRepairLink() {
    const ctx = await boot({ desktop: { tweak(handlers, state) {
      state.running = true
      const snapshot = handlers.snapshot
      handlers.snapshot = async () => {
        const value = await snapshot()
        if (value.agent.runners[0]) value.agent.runners[0].compacting = true
        return value
      }
    } } })
    const { h, desk } = ctx
    await h.waitFor(() => h.matchLabel(/已连接/).length, '连接旧桌面')
    await openSession(h, '第一个会话')
    await h.typeInto(h.byLabel('消息内容')[0], '仅发给上次连接')
    await h.pressLabel('发送消息')
    await h.waitFor(() => h.byLabel('取消待发').length, '旧连接待发')
    await h.pressLabel('返回会话列表')
    const payload = { v: 2, k: 'yan', m: 'phone', s: 'A'.repeat(43), n: 'fake', y: '123456', c: 'fake', d: ['ws://127.0.0.1:123/remote/v1/tunnel'] }
    const url = 'inkstone://relay#p=' + Buffer.from(JSON.stringify(payload)).toString('base64url')
    const receive = () => h.act(async () => { for (const cb of env.listeners.get('linking:url') ?? []) cb({ url }) })
    await receive()
    check(h.byLabel('打开手机设置').length, '已连接时忽略外部配对链接')
    await h.pressLabel('打开手机设置')
    await h.pressLabel('解除配对')
    await h.alertButton('解除配对')
    await h.waitFor(() => h.has('连接电脑'), '解除配对')
    await receive()
    check(h.inputs().some((node) => node.__props.value === '123456') && h.has('加密连接「fake」'), '解除配对后无需重启即可接收 v2 深链')
    desk.state.running = false
    await h.typeInto(h.inputs()[0], desk.baseUrl.replace('http://', ''))
    await h.typeInto(h.inputs()[1], desk.startPairing())
    await h.pressLabel('连接电脑')
    await h.waitFor(() => env.alerts.at(-1)?.title === '核对电脑身份', '核对测试桌面身份')
    await h.alertButton('一致，连接')
    await h.waitFor(() => h.matchLabel(/已连接/).length, '配对后重新连接')
    await receive()
    check(h.byLabel('打开手机设置').length, '新配对后也忽略外部配对链接')
    await openSession(h, '第一个会话')
    check(!h.byLabel('消息内容')[0].__props.value && !desk.calls.some(([name, cmd]) => name === 'command' && cmd.action === 'send'), '解绑前的待发内容不进入新配对，即使会话 id 相同')
    await ctx.close()
  }

  async function flowLive() {
    const tag = '[实时事件与发送]'
    const ctx = await boot()
    const { desk, h } = ctx
    await h.waitFor(() => h.matchLabel(/已连接/).length, `${tag} 事件流连上`)
    await openSession(h, '第一个会话')
    await h.pressLabel('打开会话详情')
    await h.waitFor(() => h.has('40%'), `${tag} 初始用量`)
    const pushed = { tokens: 99999, cost: 1.5, toolCalls: 9, messages: 4, context: { percent: 70, tokens: 70000, window: 100000 } }
    desk.server.publish({ ch: 'stats', payload: pushed, runtime: { sessionId: 's-2' } })
    await h.settle(1200)
    check(h.has('40%') && !h.has('70%'), `${tag} 其他会话的 stats 不影响当前详情`)
    desk.server.publish({ ch: 'stats', payload: pushed, runtime: { sessionId: 's-1' } })
    await h.waitFor(() => h.has('70%'), `${tag} 本会话 stats 推送实时更新用量`)
    check(h.has('100k tokens') && h.has('9 次工具'), `${tag} 推送的令牌与工具次数`, h.text().replace(/[· ]{10,}/g, '…').slice(0, 400))
    await h.pressLabel('收起会话详情')
    const box = h.byLabel('消息内容')[0]
    await h.typeInto(box, '你好吗')
    await h.pressLabel('发送消息')
    await h.waitFor(() => desk.calls.some((c) => c[0] === 'command' && c[1].action === 'send'), `${tag} 发送消息`)
    check(desk.calls.find((c) => c[0] === 'command' && c[1].action === 'send')[1].text === '你好吗', `${tag} 发送内容`)
    await h.waitFor(() => h.byLabel('消息内容')[0].__props.value === '', `${tag} 发送后清空输入`)
    desk.state.running = true
    desk.server.publish({ ch: 'state', payload: {}, runtime: { sessionId: 's-1' } })
    await h.waitFor(() => h.byLabel('停止当前运行').length, `${tag} 运行中出现停止按钮`)
    await h.pressLabel('停止当前运行')
    await h.waitFor(() => desk.calls.some((c) => c[0] === 'command' && c[1].action === 'abort'), `${tag} 停止发出 abort`)
    check(desk.calls.find((c) => c[0] === 'command' && c[1].action === 'abort')[1].runId === 'r1', `${tag} abort 带 runId`)
    await ctx.close()
  }

  async function flowRevokedLive() {
    const tag = '[连接中被撤销]'
    const ctx = await boot()
    const { desk, h, conn } = ctx
    await h.waitFor(() => h.matchLabel(/已连接/).length, `${tag} 事件流连上`)
    await desk.devices.revoke(conn.deviceId)
    desk.server.disconnectDevice(conn.deviceId)
    await h.waitFor(() => h.has('连接电脑'), `${tag} 事件流被拒后回到配对页`, 8000)
    check(env.alerts.length === 0, `${tag} 不弹无法撤销的提示`)
    await ctx.close()
  }

  async function flowQueue() {
    const tag = '[排队消息]'
    const ctx = await boot()
    const { desk, h } = ctx
    await h.waitFor(() => h.matchLabel(/已连接/).length, `${tag} 事件流连上`)
    desk.state.running = true
    desk.state.queue = { 's-1': { steering: ['先停一下，改用 pnpm'], followUp: ['做完顺便跑一下测试'] } }
    desk.state.messages = [...desk.state.messages, { id: 'a2', role: 'assistant', text: '改好了 *顺手清了缓存* 但 **还没推送**', timestamp: Date.now() - 1000 }]
    await openSession(h, '第一个会话')
    await h.waitFor(() => h.has('先停一下，改用 pnpm'), `${tag} 打开会话就显示插话`)
    check(h.has('做完顺便跑一下测试') && h.has('插话') && h.has('排队'), `${tag} 插话与排队分别标出`)
    check(h.matchLabel(/2 条消息等待发送/).length === 1, `${tag} 读屏说明等待条数`)
    check(h.has('顺手清了缓存') && !h.text().includes('*顺手清了缓存*') && !h.text().includes('**还没推送**'), `${tag} 附带说明与需要注意不再显示星号`, h.text().slice(-200))
    desk.state.queue = { 's-1': { steering: [], followUp: ['做完顺便跑一下测试'], total: 21 } }
    desk.server.publish({ ch: 'queue', payload: {}, runtime: { sessionId: 's-1' } })
    await h.waitFor(() => !h.has('先停一下，改用 pnpm'), `${tag} 插话被消费后由 queue 推送刷新掉`)
    check(h.has('做完顺便跑一下测试'), `${tag} 剩下的排队仍在`)
    check(h.matchLabel(/21 条消息等待发送/).length === 1 && h.has('还有 20 条未显示'), `${tag} 总数与未显示条数分开呈现`)
    desk.state.queue = {}
    desk.server.publish({ ch: 'queue', payload: {}, runtime: { sessionId: 's-1' } })
    await h.waitFor(() => !h.has('做完顺便跑一下测试') && !h.matchLabel(/条消息等待发送/).length, `${tag} 队列清空后整块消失`)
    await ctx.close()
  }

  async function flowParity() {
    const tag = '[端差异补齐]'
    const { createHash } = await import('node:crypto')
    const question = { id: 'approval:11111111-2222-3333-4444-555555555555', sessionId: 's-1', runId: 'approval:11111111-2222-3333-4444-555555555555', method: 'confirm', sensitive: true, title: '运行危险命令', message: JSON.stringify({ kind: 'danger', tool: 'bash', detail: 'rm -rf build', cwd: 'E:/work/repo' }), deadline: Date.now() + 600_000 }
    question.approvalDigest = createHash('sha256').update(JSON.stringify([question.id, question.sessionId, question.runId, question.method, question.sensitive, question.title, question.message, []])).digest('hex')
    const approvals = []
    const ctx = await boot({ desktop: { tweak(handlers, state) {
      handlers.questions = async () => state.approvalOpen ? [question] : []
      handlers.humanApproval = async (id, answer) => { approvals.push({ id, ...answer }); state.approvalOpen = false; return { ok: true, data: { questionId: id } } }
    } } })
    const { desk, h } = ctx
    await h.waitFor(() => h.matchLabel(/已连接/).length, `${tag} 事件流连上`)
    desk.state.messages = [
      { id: 'u1', role: 'user', text: '帮我整理数据', timestamp: Date.now() - 60_000 },
      { id: 'a1', role: 'assistant', text: '结果如下：\n| 项目 | 数值 |\n| --- | --- |\n| 访问 | 120 |\n\n```yan-stats\n{"title":"本周概览","items":[{"label":"新用户","value":"42"}]}\n```', timestamp: Date.now() - 59_000 },
      { id: 'h1', role: 'user', text: '[循环恢复 · 自动继续 1/1]\n上一轮因输出重复被安全中止。', timestamp: Date.now() - 50_000 },
      { id: 'u2', role: 'user', text: '再跑一遍统计', timestamp: Date.now() - 40_000 },
      { id: 'a2', role: 'assistant', text: '', error: 'prompt is too long: 250000 tokens > 200000 maximum context', timestamp: Date.now() - 39_000 }
    ]
    await openSession(h, '第一个会话')
    await h.waitFor(() => h.has('输出重复已中止，自动继续'), `${tag} 宿主续跑显示为短提示`)
    check(!h.has('上一轮因输出重复被安全中止'), `${tag} 不再显示宿主指令原文`)
    check(h.has('访问') && h.has('120') && !h.text().includes('| 访问 |'), `${tag} 表格按单元格显示`)
    check(h.has('本周概览') && h.has('新用户') && !h.text().includes('"items"'), `${tag} yan-stats 显示为可读的标题与数值`)
    check(h.has('上下文超出模型上限'), `${tag} 错误按类型给出标题`)
    await h.pressText('重试')
    await h.waitFor(() => desk.calls.some((c) => c[0] === 'command' && c[1].action === 'send'), `${tag} 重试发出消息`)
    check(desk.calls.find((c) => c[0] === 'command' && c[1].action === 'send')[1].text === '再跑一遍统计', `${tag} 重试重发的是出错前的那条消息`)
    await h.pressText('压缩上下文')
    await h.waitFor(() => desk.calls.some((c) => c[0] === 'compact'), `${tag} 上下文超限时可直接压缩`)
    desk.state.running = true
    desk.server.publish({ ch: 'state', payload: {}, runtime: { sessionId: 's-1' } })
    await h.waitFor(() => h.byLabel('停止当前运行').length, `${tag} 进入运行中`)
    await h.typeInto(h.byLabel('消息内容')[0], '顺便看下日志')
    await h.pressLabel('发送消息')
    await h.waitFor(() => desk.calls.some((c) => c[0] === 'command' && c[1].action === 'send' && c[1].text === '顺便看下日志'), `${tag} 运行中发送`)
    check(desk.calls.find((c) => c[0] === 'command' && c[1].text === '顺便看下日志')[1].mode === 'steer', `${tag} 运行中发送按插话送达`)
    desk.state.approvalOpen = true
    desk.server.publish({ ch: 'approval', payload: {}, runtime: { sessionId: 's-1' } })
    await h.waitFor(() => h.has('本会话内允许这条命令'), `${tag} 命令审批卡提供「本会话内允许这条命令」`)
    check(!h.has('本会话内都允许'), `${tag} 命令审批不写成「本会话内都允许」`)
    await h.pressText('本会话内允许这条命令')
    await h.waitFor(() => approvals.length === 1, `${tag} 审批已发出`)
    check(approvals[0].confirmed === true && approvals[0].scope === 'session', `${tag} 审批带上本会话范围`, JSON.stringify(approvals[0]))
    await ctx.close()
  }

  async function flowStream() {
    const tag = '[流式增量]'
    const ctx = await boot()
    const { desk, h } = ctx
    await h.waitFor(() => h.matchLabel(/已连接/).length, `${tag} 事件流连上`)
    await openSession(h, '第一个会话')
    desk.state.running = true
    // 电脑的历史快照里这条回复一直是空的：屏幕上出现的字只能来自 msg-update 增量
    const live = { id: 'live-1', role: 'assistant', text: '', timestamp: Date.now() }
    desk.state.messages = [...desk.state.messages, live]
    desk.server.publish({ ch: 'state', payload: {}, runtime: { sessionId: 's-1' } })
    desk.server.publish({ ch: 'msg-add', payload: live, runtime: { sessionId: 's-1' } })
    desk.server.publish({ ch: 'msg-update', payload: { id: 'live-1', patch: { textDelta: '流式第一段' } }, runtime: { sessionId: 's-1' } })
    await h.waitFor(() => h.has('流式第一段'), `${tag} 增量直接显示`)
    desk.server.publish({ ch: 'msg-update', payload: { id: 'live-1', patch: { textDelta: '，第二段' } }, runtime: { sessionId: 's-1' } })
    await h.waitFor(() => h.has('流式第一段，第二段'), `${tag} 后续增量接在后面`)
    await h.settle(1500)
    check(h.has('流式第一段，第二段'), `${tag} 拉回的旧快照不吞掉已显示的字`, h.text().slice(-200))
    check(desk.calls.some((c) => c[0] === 'history'), `${tag} 历史接口仍在对账`)
    desk.state.running = false
    desk.state.messages = desk.state.messages.map((m) => m.id === 'live-1' ? { ...m, text: '最终回复以电脑为准' } : m)
    desk.server.publish({ ch: 'state', payload: {}, runtime: { sessionId: 's-1' } })
    desk.server.publish({ ch: 'msg-update', payload: { id: 'live-1', patch: { usage: {} } }, runtime: { sessionId: 's-1' } })
    await h.waitFor(() => h.has('最终回复以电脑为准') && !h.has('流式第一段'), `${tag} 结束后以电脑的最终文字为准`)
    await ctx.close()
  }

  return [
    ['会话发件箱', flowOutbox],
    ['解绑后重配', flowRepairLink],
    ['实时事件与发送', flowLive],
    ['流式增量', flowStream],
    ['端差异补齐', flowParity],
    ['排队消息', flowQueue],
    ['连接中被撤销', flowRevokedLive]
  ]
}
