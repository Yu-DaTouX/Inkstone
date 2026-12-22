export const meta = { description: '右栏与会话栏开合时，逐帧检查消息列、输入框与回到最新消息按钮；右栏开合时消息区逐帧跟着面板边缘变宽变窄，正文从不超出消息流、不压到面板，会话栏开合正文右缘逐帧跟着栏边走' }

const PROBE = (action) => `(async () => {
  const reserveBefore = document.querySelector('.v3-chat')?.dataset.barReserve ?? null
  const samples = []
  const t0 = performance.now()
  const tick = () => setTimeout(measure, 0)
  const measure = () => {
    const p = document.querySelector('[data-turn-id="glide-a"] p')
    const c = document.querySelector('.v3-composer > :first-child')?.getBoundingClientRect()
    const b = document.querySelector('[data-testid="v3-jump"]')?.getBoundingClientRect()
    const pr = p?.getBoundingClientRect()
    const bar = document.querySelector('.v3-sessionbar')
    // 会话栏的擦除和正文让位共用 --bar-open，可见边缘按同一个值算
    const bo = bar ? parseFloat(getComputedStyle(bar.parentElement).getPropertyValue('--bar-open')) || 0 : null
    const br = bar?.getBoundingClientRect()
    const edge = bar ? br.left + (1 - bo) * br.width : null
    const stream = document.querySelector('.v3-stream')
    const sr = stream?.getBoundingClientRect()
    const surface = document.querySelector('[data-rp-surface]')?.getBoundingClientRect()
    samples.push([performance.now() - t0, pr ? Math.round(pr.left) : -1, pr ? Math.round(pr.width) : -1, c ? Math.round(c.left) : -1, c && b ? Math.abs(c.right - b.right) : null, pr ? pr.right : null, edge, c && pr ? Math.abs((c.left + c.right) / 2 - (pr.left + pr.right) / 2) : null, br ? br.width : null, sr ? sr.left + stream.clientWidth : null, surface && surface.width > 0 ? surface.left : null])
    if (performance.now() - t0 < 900) requestAnimationFrame(tick)
  }
  measure()
  ${action}
  await new Promise(r => setTimeout(r, 1000))
  const settled = samples.slice(2)
  const steps = (i) => settled.slice(1).filter((s, k) => s[i] !== settled[k][i]).length
  const jump = (i) => Math.max(0, ...settled.slice(1).map((s, k) => Math.abs(s[i] - settled[k][i])))
  const lefts = samples.map(s => s[1])
  const seq = samples.filter((s, i) => i === 0 || s[1] !== samples[i - 1][1]).slice(0, 12).map(s => Math.round(s[0]) + ':' + s[1]).join(' ')
  const maxWidth = Math.max(...samples.map(s => s[2]))
  // 单栏模式让位 = 栏宽 + 16，栏边按栏宽走：正文右缘应按 (栏宽 + 16) / 栏宽 的比例跟着栏边
  const pushedSamples = samples.filter(s => s[6] !== null && s[2] < maxWidth - 1)
  const ref = pushedSamples[0]
  const pushed = pushedSamples.map(s => s[5] - (ref[5] + (s[6] - ref[6]) * (s[8] + 16) / s[8]))
  const overlap = Math.max(-1e9, ...samples.filter(s => s[6] !== null).map(s => s[5] - s[6]))
  const centerGap = Math.max(0, ...samples.filter(s => s[7] !== null).map(s => s[7]))
  // 右栏：正文超出消息流可见区（被裁）、压到面板底下的最大像素；列每帧位移不超过面板边缘同帧位移（跟着面板走，不抢跑也不整段跳）
  const clip = Math.round(Math.max(-1e9, ...samples.filter(s => s[5] !== null && s[9] !== null).map(s => s[5] - s[9])))
  const underPanel = Math.round(Math.max(-1e9, ...samples.filter(s => s[5] !== null && s[10] !== null).map(s => s[5] - s[10])))
  const edgeOf = (s) => s[10] ?? s[9]
  const ahead = Math.round(Math.max(0, ...settled.slice(1).map((s, k) => Math.abs(s[1] - settled[k][1]) - Math.abs(edgeOf(s) - edgeOf(settled[k])))))
  return { clip, underPanel, ahead, seq, pushedFrames: pushed.length, pushSpread: pushed.length ? Math.round(Math.max(...pushed) - Math.min(...pushed)) : null, overlap: Math.round(overlap), centerGap: Math.round(centerGap), reserve: [reserveBefore, document.querySelector('.v3-chat')?.dataset.barReserve ?? null], range: Math.max(...lefts) - Math.min(...lefts), steps: steps(1), jump: jump(1), composerSteps: steps(3), composerJump: jump(3), jumpButtonGap: samples.some(s => s[4] === null) ? null : Math.max(...samples.map(s => s[4])), widths: new Set(samples.map(s => s[2])).size }
})()`

export default async function run({ cdp, check, waitFor, sleep, newSession, report }) {
  // 右栏开合时外层占位与面板同曲线逐帧变宽：消息区右缘每帧贴着面板边缘，列被面板推着走、宽度跟着逐帧收放
  const rightPanelChecks = (name, r) => {
    check(`${name}：正文从不超出消息流可见区（不被裁掉）`, r.clip <= 1, r)
    check(`${name}：正文从不压到右栏底下`, r.underPanel <= 1, r)
    check(`${name}：消息列跟着面板边缘逐帧走，没有整段跳变`, r.range <= 40 || (r.steps >= 3 && r.ahead <= 2), r)
    check(`${name}：输入框每帧和正文居中对齐`, r.centerGap <= 2, r)
  }
  const ev = (expr) => cdp.evaluate(expr)
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false })
  await newSession()
  await ev(`window.__yanStore.getState().patchSettings({ panelMotionMs: 300, reduceMotion: false, workspaceTiles: true })`)
  await ev(`(() => {
    const text = Array.from({ length: 20 }, (_, i) => '第 ' + i + ' 段：现在会先检查输出目录，已有同名文件时不再静默覆盖，并补了对应的测试用例和说明。').join('\\n\\n')
    window.__yanStore.setState(s => ({ messages: [{ id: 'glide-u', role: 'user', text: '看看导出脚本' }, { id: 'glide-a', role: 'assistant', text }], session: { ...s.session, isAgentRunning: false, isStreaming: false }, historyLoading: false, switchLoading: false }))
  })()`)
  await waitFor(`!!document.querySelector('[data-turn-id="glide-a"] p')`, 12000)
  await waitFor(`!document.documentElement.matches('[data-window-resizing], [data-motion-hold], [data-reduce-motion]')`, 12000)
  await sleep(600)
  const panelOpen = `document.querySelector('.v3-root').dataset.panel === 'inline'`
  if (await ev(panelOpen)) { await ev(`document.querySelector('[data-testid="v3-head-panel-toggle"]').click()`); await sleep(900) }
  await ev(`(() => {
    const stream = document.querySelector('.v3-stream')
    stream.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true }))
    stream.scrollTop = 0
  })()`)
  await waitFor(`!!document.querySelector('[data-testid="v3-jump"]')`, 5000)
  const toggle = `document.querySelector('[data-testid="v3-head-panel-toggle"]').click()`
  const bar = `document.querySelector('[data-testid="v3-head-sessionbar-toggle"]').click()`
  report.state = await ev(`({ chat: document.querySelector('.v3-chat')?.clientWidth, bar: !!document.querySelector('.v3-sessionbar'), pressed: document.querySelector('[data-testid="v3-head-sessionbar-toggle"]')?.getAttribute('aria-pressed'), tiles: window.__yanStore.getState().settings?.workspaceTiles, msgs: window.__yanStore.getState().messages.length, chats: [...document.querySelectorAll('.v3-chat')].map(c => [c.dataset.barReserve ?? '-', c.dataset.sessionbar ?? '-', c.clientWidth]) })`)
  report.glide = {}
  for (const [name, action] of [['会话栏收起', bar], ['会话栏展开', bar], ['右栏打开', toggle], ['右栏收起', toggle]]) {
    const r = await ev(PROBE(action))
    report.glide[name] = r
    check(`${name}：回到最新消息按钮始终与输入框右缘对齐`, r.jumpButtonGap !== null && r.jumpButtonGap <= 4, r)
    if (action === bar) {
      // 会话栏让位随 --bar-open 逐帧过渡，正文跟着重排；要求同帧同曲线，而不是只重排一次
      check(`${name}：正文右缘逐帧跟着会话栏边缘走`, r.pushedFrames >= 3 && r.pushSpread <= 3, r)
      check(`${name}：正文从不压到会话栏可见部分`, r.overlap <= 1, r)
      check(`${name}：输入框每帧和正文居中对齐`, r.centerGap <= 2, r)
      await sleep(300)
      continue
    }
    rightPanelChecks(name, r)
    await sleep(300)
  }
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1900, height: 1000, deviceScaleFactor: 1, mobile: false })
  await sleep(900)
  for (const [name, action] of [['宽窗右栏打开', toggle], ['宽窗右栏收起', toggle]]) {
    const r = await ev(PROBE(action))
    report.glide[name] = r
    check(`${name}：消息列有移动`, r.range > 40, r)
    rightPanelChecks(name, r)
    check(`${name}：回到最新消息按钮始终与输入框右缘对齐`, r.jumpButtonGap !== null && r.jumpButtonGap <= 4, r)
    await sleep(300)
  }
  check('至少有一组开合让消息列移动', Object.values(report.glide).some((r) => r.range > 40), report.glide)
  await ev(`window.__yanStore.getState().patchSettings({ reduceMotion: true })`)
  await waitFor(`document.documentElement.dataset.reduceMotion === 'true'`, 5000).catch(() => {})
  const reduced = await ev(PROBE(toggle))
  report.reduced = reduced
  check('减少动效时消息列直接到位且按钮保持对齐', reduced.steps <= 2 && reduced.jumpButtonGap !== null && reduced.jumpButtonGap <= 4, reduced)
  await ev(`document.querySelector('[data-testid="v3-jump"]').click()`)
  await waitFor(`(() => {
    const stream = document.querySelector('.v3-stream')
    return stream.scrollHeight - stream.clientHeight - stream.scrollTop <= 2 && !document.querySelector('[data-testid="v3-jump"]')
  })()`, 5000)
  check('点击按钮回到最新消息后按钮隐藏', true)

  // 回归：空会话切进虚拟列表长会话时，行尚未挂出前不得拿 0 边距外层算位移，消息流每帧与输入框对齐且不起横向滑入动画
  await ev(`window.__yanStore.getState().patchSettings({ reduceMotion: false, panelMotionMs: 300, workspaceTiles: true })`)
  await waitFor(`!document.documentElement.matches('[data-reduce-motion]')`, 5000)
  await newSession()
  await waitFor(`window.__yanStore.getState().messages.length === 0 && !document.querySelector('.v3-sessionbar')`, 5000)
  await sleep(250)
  const vSwitch = await ev(`(async () => {
    const msgs = Array.from({ length: 120 }, (_, i) => ({
      id: 'vs-' + i,
      role: i % 2 === 0 ? 'user' : 'assistant',
      text: i % 2 === 0 ? '第 ' + i + ' 轮问题' : '第 ' + i + ' 轮答复：检查切换虚拟列表长会话时的水平列对齐情况。'
    }))
    const samples = []
    let sawSlide = false
    const t0 = performance.now()
    const tick = () => {
      const inner = document.querySelector('.v3-stream > :first-child')
      if (inner && inner.getAnimations().length > 0) sawSlide = true
      const msg = document.querySelector('.v3-stream-row .v3-msg')
      const comp = document.querySelector('.v3-composer > :first-child')
      if (msg && comp) {
        const mr = msg.getBoundingClientRect()
        const cr = comp.getBoundingClientRect()
        if (mr.width > 0 && cr.width > 0) {
          samples.push({ t: Math.round(performance.now() - t0), mLeft: Math.round(mr.left), gap: Math.round(Math.abs((mr.left + mr.right) / 2 - (cr.left + cr.right) / 2)) })
        }
      }
      if (performance.now() - t0 < 550) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
    window.__yanStore.setState(s => ({
      messages: msgs,
      session: { ...s.session, sessionId: 'vs-session', isAgentRunning: false, isStreaming: false },
      historyLoading: false,
      switchLoading: false
    }))
    await new Promise(r => setTimeout(r, 650))
    const lefts = samples.map(s => s.mLeft)
    const lastComp = document.querySelector('.v3-composer > :first-child')?.getBoundingClientRect()
    const lastMsg = document.querySelector('.v3-stream-row .v3-msg')?.getBoundingClientRect()
    const finalGap = lastComp && lastMsg ? Math.round(Math.abs((lastMsg.left + lastMsg.right) / 2 - (lastComp.left + lastComp.right) / 2)) : null
    return {
      count: samples.length,
      sawSlide,
      finalGap,
      leftRange: lefts.length ? Math.max(...lefts) - Math.min(...lefts) : null,
      first: samples.slice(0, 6)
    }
  })()`)
  report.virtualSwitch = vSwitch
  check('空会话切进长虚拟列表：首帧起消息列即在最终居中位置、不从左侧滑入', vSwitch.count >= 5 && !vSwitch.sawSlide && vSwitch.finalGap !== null && vSwitch.finalGap <= 2 && vSwitch.leftRange <= 2, vSwitch)
}
