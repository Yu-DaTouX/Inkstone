;(async () => {
  const out = ['=== 长会话流式：视口外历史轮次跳过渲染 ===']
  const probe = window.__yanProbe
  const { wait, byTestId: q, checkLines } = probe
  const until = (predicate, ms = 8000) => probe.until(predicate, ms)
  const check = checkLines(out, true)
  const store = window.__yanStore
  if (!check(await until(() => q('composer-input') && store?.getState().settings), '隔离渲染器已就绪')) return out.join('\n')

  const { session, messages, applyPush, runTail } = store.getState()
  const original = { session, messages, applyPush, runTail }
  const stamp = Date.now()
  const MARK = `寻址标记${stamp.toString(36)}`
  // 全量渲染场景须同时低于轮次、消息数和内容权重阈值。
  const PAIRS = 38
  const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()))
  const frames = async (n) => { for (let i = 0; i < n; i++) await frame() }

  const reply = (i) => [
    `## 第 ${i} 轮：模块梳理`,
    '',
    `这一轮检查了第 ${i} 组文件的调用关系，结论如下。${i === 2 ? MARK : ''}`,
    '',
    ...Array.from({ length: 4 }, (_, p) => `段落 ${p + 1}：读取配置、解析参数、建立连接、写回结果，每一步都记录耗时并在失败时回退。这里的文字故意写长一些，让换行和行内 \`code\` 都参与排版，模拟真实回复的密度。`),
    '',
    '```ts',
    ...Array.from({ length: 18 }, (_, l) => `export function step${i}_${l}(input: Record<string, number>): number { return Object.values(input).reduce((a, b) => a + b * ${l}, ${i}) }`),
    '```',
    '',
    '| 文件 | 行数 | 状态 |',
    '|---|---|---|',
    ...Array.from({ length: 8 }, (_, r) => `| src/module-${i}/part-${r}.ts | ${120 + r * 7} | ${r % 2 ? '已改' : '未动'} |`),
    '',
    ...Array.from({ length: 6 }, (_, k) => `- 要点 ${i}.${k + 1}：保持接口不变，补充边界测试`)
  ].join('\n')

  const history = (tag) => {
    const list = []
    for (let i = 0; i < PAIRS; i++) {
      list.push({ id: `ls-${tag}-u${i}`, role: 'user', text: `第 ${i} 个问题：看一下 module-${i} 的调用链`, timestamp: stamp + i * 2 })
      list.push({ id: `ls-${tag}-a${i}`, role: 'assistant', text: reply(i), timestamp: stamp + i * 2 + 1 })
    }
    return list
  }
  const probeSession = { ...session, sessionId: 'longstream-probe', isAgentRunning: true, isStreaming: true }
  const box = () => document.querySelector('.v3-stream')
  const turns = () => [...document.querySelectorAll('.v3-stream-inner > .v3-msg')]
  const push = applyPush
  const describe = () => {
    const current = store.getState()
    return `消息 ${current.messages.length}，轮次 ${turns().length}，虚拟行 ${document.querySelectorAll('.v3-stream-row').length}，容器 ${!!box()}，当前夹具 ${current.messages[0]?.id?.startsWith('ls-') ?? false}`
  }
  const off = document.createElement('style')
  off.textContent = '.v3-stream-inner > .v3-msg { content-visibility: visible !important; }'

  const load = async (tag) => {
    store.setState({ session: probeSession, messages: history(tag) })
    const ready = await until(() => turns().length >= PAIRS * 2 && turns()[0]?.dataset.turnId === `ls-${tag}-u0` && !!box())
    if (!ready) throw new Error(`${tag} 长会话加载失败：${describe()}`)
    await frames(4)
    box().scrollTop = box().scrollHeight
    await frames(10)
  }

  // 每 16ms 推一段增量，统计主线程空闲（requestIdleCallback 给出的空闲时长）与帧间隔
  const stream = async (tag, ms) => {
    const id = `ls-${tag}-live`
    push({ ch: 'msg-add', payload: { id, role: 'assistant', text: '', timestamp: Date.now() } })
    // 流式结束时每个代码块会再计 1500 权重；限制频率，避免切换虚拟列表并替换滚动容器。
    const chunks = ['流式输出的一小段文字，', '带 `行内代码` 和**强调**，', '\n\n- 新的要点\n', '继续补充说明。']
    const code = '\n\n```ts\nconst x = 1\n```\n\n'
    let idle = 0
    let alive = true
    const idleLoop = (deadline) => { idle += deadline.timeRemaining(); if (alive) requestIdleCallback(idleLoop) }
    requestIdleCallback(idleLoop)
    const gaps = []
    let last = performance.now()
    const rafLoop = (now) => { gaps.push(now - last); last = now; if (alive) requestAnimationFrame(rafLoop) }
    requestAnimationFrame(rafLoop)
    let sent = 0
    const start = performance.now()
    const timer = setInterval(() => {
      push({ ch: 'msg-update', payload: { id, patch: { textDelta: sent % 20 === 19 ? code : chunks[sent % chunks.length] } } })
      sent++
    }, 16)
    await wait(ms)
    clearInterval(timer)
    alive = false
    const wall = performance.now() - start
    await frames(2)
    const tailMessage = store.getState().messages.at(-1)
    if (tailMessage?.id !== id || !tailMessage.text || turns().length < PAIRS * 2) {
      throw new Error(`${tag} 流式夹具未保持到采样结束：${describe()}，尾消息匹配 ${tailMessage?.id === id}`)
    }
    gaps.sort((a, b) => a - b)
    return {
      busy: Math.max(0, Math.min(100, 100 * (1 - idle / wall))),
      janky: gaps.filter((g) => g > 50).length,
      frames: gaps.length,
      p95: gaps[Math.floor(gaps.length * 0.95)] ?? 0,
      sent
    }
  }
  const fmt = (r) => `主线程忙 ${r.busy.toFixed(0)}%，帧 ${r.frames}，卡顿帧(>50ms) ${r.janky}，p95 帧间隔 ${r.p95.toFixed(1)}ms，推送 ${r.sent} 段`

  try {
    // The desktop's idle runner can publish an empty snapshot mid-sample. Only the fixture owns this stream.
    const hostView = new Set(['runners', 'state', 'sync', 'sync-delta', 'msg-add', 'msg-update', 'turn-settled'])
    store.setState({ applyPush: (message) => { if (!hostView.has(message.ch)) applyPush(message) } })
    await load('warm')
    check(turns().length >= PAIRS * 2, `灌入 ${PAIRS * 2} 轮长会话`)
    check(!document.querySelector('.v3-stream-row'), '未进入虚拟列表（走全量渲染路径）')
    await stream('warm', 1000)
    const backdrop = document.querySelector('.v3-home-image[data-in-session] .v3-home-shader')
    check(!!backdrop && getComputedStyle(backdrop).pointerEvents === 'none' && Number(getComputedStyle(backdrop).opacity) < 1, '默认会话背景已淡化且不拦截指针')
    const rect = box().getBoundingClientRect()
    check(box().contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)), '消息区中心命中滚动容器或其内容')

    out.push('', '--- 对照：关闭 content-visibility ---')
    document.head.appendChild(off)
    await load('base')
    const base = await stream('base', 5000)
    out.push('  ' + fmt(base))
    off.remove()

    out.push('', '--- 修复后 ---')
    await load('fix')
    const fixed = await stream('fix', 5000)
    out.push('  ' + fmt(fixed))
    check(fixed.busy < base.busy, '主线程占用下降', `${base.busy.toFixed(0)}% → ${fixed.busy.toFixed(0)}%`)
    check(fixed.janky <= base.janky, '卡顿帧不增加', `${base.janky} → ${fixed.janky}`)

    out.push('', '--- 功能检查 ---')
    const list = turns()
    const cv = (el) => getComputedStyle(el).contentVisibility
    check(cv(list[0]) === 'auto' && cv(list.at(-1)) === 'visible' && cv(list.at(-3)) === 'visible', '历史轮次 content-visibility:auto，最后三轮常驻', `${cv(list[0])} / ${cv(list.at(-1))}`)
    const s = box()
    const gap = () => s.scrollHeight - s.scrollTop - s.clientHeight
    check(gap() < 4, '流式期间一直贴底', `距底 ${gap().toFixed(1)}px`)

    // 向上逐屏滚动：新进入视口的历史轮次从占位高度变为真实高度，阅读位置不能跳
    store.setState({ session: { ...probeSession, isAgentRunning: false, isStreaming: false } })
    await frames(10)
    if (!s.isConnected || !turns().length) throw new Error(`流式结束后全量列表已被替换：${describe()}`)
    let drift = 0
    let steps = 0
    while (s.scrollTop > 0 && steps < 400) {
      s.dispatchEvent(new CustomEvent('yan-scroll-intent', { bubbles: true }))
      s.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true }))
      const rect = s.getBoundingClientRect()
      const ref = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)?.closest('.v3-msg')
      const before = ref?.getBoundingClientRect().top
      const from = s.scrollTop
      s.scrollTop = from - Math.round(s.clientHeight * 0.8)
      const moved = from - s.scrollTop
      await frames(2)
      if (ref && before !== undefined) drift = Math.max(drift, Math.abs(ref.getBoundingClientRect().top - (before + moved)))
      steps++
    }
    check(steps > 0 && drift <= 2, '逐屏上滚时阅读位置不跳', `最大偏移 ${drift.toFixed(1)}px，${steps} 步`)
    await frames(6)
    const first = turns()[0].getBoundingClientRect()
    check(s.scrollTop === 0 && first.top >= s.getBoundingClientRect().top - 1 && first.top < s.getBoundingClientRect().top + 80, '能滚到会话开头，第一轮在顶部')

    // 查找：目标只在第 2 轮回复里，从底部发起
    s.scrollTop = s.scrollHeight
    await frames(6)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }))
    const opened = await until(() => q('v3-session-findbar')?.querySelector('input'), 3000)
    if (check(opened, '查找栏打开')) {
      const input = q('v3-session-findbar').querySelector('input')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, MARK)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      const inView = () => {
        const range = [...(CSS.highlights.get('session-find-active') ?? [])][0]
        if (!range) return false
        const r = range.getBoundingClientRect()
        const b = s.getBoundingClientRect()
        return r.height > 0 && r.top >= b.top && r.bottom <= b.bottom
      }
      check(await until(() => (CSS.highlights.get('session-find')?.size ?? 0) > 0, 4000), '查找能命中视口外的历史轮次', `命中 ${CSS.highlights.get('session-find')?.size ?? 0}`)
      if (!inView()) input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      check(await until(inView, 4000), '当前匹配滚进视口')
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await until(() => !q('v3-session-findbar'), 2000)
    }

    // 跳转到消息：从底部定位第 1 个问题
    s.scrollTop = s.scrollHeight
    await frames(6)
    const located = await store.getState().locateMessage('ls-fix-u1')
    await wait(900)
    const target = document.querySelector('.v3-msg[data-turn-id="ls-fix-u1"], [data-msg-id="ls-fix-u1"]')
    const tr = target?.getBoundingClientRect()
    const br = s.getBoundingClientRect()
    check(located && tr && tr.top >= br.top - 1 && tr.bottom <= br.bottom + 1, '跳转到消息后目标在视口内', tr ? `目标 ${Math.round(tr.top - br.top)}px / 视口 ${Math.round(br.height)}px` : '找不到目标')
  } catch (error) {
    out.push(`  ✗ 场景异常：${error?.stack ?? error}`)
  } finally {
    off.remove()
    store.setState(original)
  }
  return out.join('\n')
})()
