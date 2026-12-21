export const meta = { description: '右栏与会话栏开合时，逐帧检查消息列、输入框与回到最新消息按钮；右栏开合时占位一次到位、面板原位淡入淡出，正文无裁切、无重影（面板可见时不与正文交叠），列宽只变一次，进出对称；会话栏开合正文右缘逐帧跟着栏边走' }

const PROBE = (action, span = 900) => `(async () => {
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
    const surfaceEl = document.querySelector('.t3-rp--docked [data-rp-surface]')
    const surface = surfaceEl?.getBoundingClientRect()
    const surfaceOp = surfaceEl ? +getComputedStyle(surfaceEl).opacity : 0
    const root = document.querySelector('.v3-root')
    samples.push([performance.now() - t0, pr ? Math.round(pr.left) : -1, pr ? Math.round(pr.width) : -1, c ? Math.round(c.left) : -1, c && b ? Math.abs(c.right - b.right) : null, pr ? pr.right : null, edge, c && pr ? Math.abs((c.left + c.right) / 2 - (pr.left + pr.right) / 2) : null, br ? br.width : null, sr ? sr.left + stream.clientWidth : null, surface && surface.width > 0 && surfaceOp > 0.02 ? surface.left : null, +surfaceOp.toFixed(3),
      sr ? sr.left : null, pr ? pr.left : null, surfaceEl ? parseFloat(getComputedStyle(surfaceEl).translate) || 0 : null,
      document.documentElement.hasAttribute('data-rp-sheet-open') || !!document.querySelector('.t3-rp-frame__sheet[data-open]'), root?.dataset.side ?? null, !!document.querySelector('.t3-rp--docked'), root?.dataset.panel ?? null])
    if (performance.now() - t0 < ${span}) requestAnimationFrame(tick)
  }
  measure()
  ${action}
  await new Promise(r => setTimeout(r, ${span} + 100))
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
  // 右栏：正文超出消息流可见区（被裁）、与仍看得见的面板交叠（重影）的最大像素；列宽变化的帧数；面板淡入/淡出的帧数和时长
  // 有效样本：正文段落、消息流都量得到的帧；没有有效样本时边界检查不能算通过
  const valid = samples.filter(s => s[5] !== null && s[9] !== null && s[12] !== null)
  const clip = valid.length ? Math.round(Math.max(...valid.map(s => s[5] - s[9]))) : null
  const clipLeft = valid.length ? Math.round(Math.max(...valid.map(s => s[12] - s[13]))) : null
  const panelSeen = samples.filter(s => s[5] !== null && s[10] !== null)
  const underPanel = panelSeen.length ? Math.round(Math.max(...panelSeen.map(s => s[5] - s[10]))) : null
  const shifts = samples.filter(s => s[14] !== null && s[11] > 0.02).map(s => s[14])
  const first = samples[0], last = samples.at(-1)
  const widthSteps = samples.slice(1).filter((s, k) => Math.abs(s[2] - samples[k][2]) > 1).length
  const fades = samples.filter((s, k) => k && s[11] !== samples[k - 1][11])
  const fadeFrames = samples.filter(s => s[11] > 0.02 && s[11] < 0.98).length
  const fadeMs = fades.length ? Math.round(fades.at(-1)[0] - fades[0][0]) : 0
  const opJump = Math.max(0, ...samples.slice(1).map((s, k) => s[17] && samples[k][17] ? Math.abs(s[11] - samples[k][11]) : 0))
  return { valid: valid.length, total: samples.length, panelSamples: panelSeen.length, clipLeft, start: { op: first[11], docked: first[17], side: first[16], panel: first[18] }, end: { op: last[11], docked: last[17], side: last[16], panel: last[18] }, shiftMax: shifts.length ? Math.max(...shifts) : null, shiftMin: shifts.length ? Math.min(...shifts) : null, shiftFirst: shifts[0] ?? null, shiftLast: shifts.at(-1) ?? null, sheetFrames: samples.filter(s => s[15]).length, timeline: samples.filter((s, k) => !k || s[16] !== samples[k - 1][16] || s[17] !== samples[k - 1][17] || s[18] !== samples[k - 1][18] || s[15] !== samples[k - 1][15]).map(s => Math.round(s[0]) + ':' + s[16] + '/' + (s[17] ? 'docked' : '-') + '/' + s[18] + (s[15] ? '/SHEET' : '')), clip, underPanel, widthSteps, fadeFrames, fadeMs, seq, pushedFrames: pushed.length, pushSpread: pushed.length ? Math.round(Math.max(...pushed) - Math.min(...pushed)) : null, overlap: Math.round(overlap), centerGap: Math.round(centerGap), reserve: [reserveBefore, document.querySelector('.v3-chat')?.dataset.barReserve ?? null], range: Math.max(...lefts) - Math.min(...lefts), steps: steps(1), jump: jump(1), composerSteps: steps(3), composerJump: jump(3), opJump, jumpButtonGap: samples.some(s => s[4] === null) ? null : Math.max(...samples.map(s => s[4])), widths: new Set(samples.map(s => s[2])).size }
})()`

export default async function run({ cdp, check, waitFor, sleep, newSession, report }) {
  // 右栏开合：占位一次到位（打开时在开始、收起时在面板淡出播完后），列宽只变一次，宽度不变时才允许纯平移；
  // 面板只在自己的占位里淡入淡出，看得见的每一帧都不与正文交叠
  const MS = 300
  const rightPanelChecks = (name, r, opening) => {
    check(`${name}：有效几何样本足够（≥ 30 帧）`, r.valid >= 30, { valid: r.valid, total: r.total })
    check(`${name}：正文左右两侧都不越出消息流可见区（不被裁掉）`, r.clip !== null && r.clip <= 1 && r.clipLeft !== null && r.clipLeft <= 1, r)
    check(`${name}：面板看得见时正文不在它底下（无重影，且有面板可见的有效样本）`, r.panelSamples > 0 && r.underPanel !== null && r.underPanel <= 1, r)
    check(`${name}：列宽只变一次，不逐帧跟随`, r.widthSteps <= 1, r)
    check(`${name}：起终态正确（${opening ? '无面板 → 面板完全不透明' : '面板完全不透明 → 已卸载'}）`, opening ? !r.start.docked && r.end.docked && r.end.op === 1 && r.end.panel === 'inline' : r.start.docked && r.start.op === 1 && !r.end.docked && r.end.panel === 'closed', { start: r.start, end: r.end })
    check(`${name}：面板沿右边 16px 位移（${opening ? '16 → 0' : '0 → 16'}），淡变时长在 ${MS}ms 档内`, r.shiftMax !== null && r.shiftMin >= -0.5 && r.shiftMax <= 16.5 && r.shiftMax >= 8 && (opening ? r.shiftFirst > r.shiftLast : r.shiftLast > r.shiftFirst) && r.fadeFrames >= 3 && r.fadeMs >= MS * 0.75 && r.fadeMs <= MS + 60, { shiftFirst: r.shiftFirst, shiftLast: r.shiftLast, shiftMax: r.shiftMax, fadeMs: r.fadeMs, fadeFrames: r.fadeFrames })
    check(`${name}：输入框每帧和正文居中对齐`, r.centerGap <= 2, r)
  }
  const symmetric = (open, close) => check(`右栏进出对称（${open.name} / ${close.name}）`, Math.abs(open.r.fadeMs - close.r.fadeMs) <= 45, { open: { frames: open.r.fadeFrames, ms: open.r.fadeMs }, close: { frames: close.r.fadeFrames, ms: close.r.fadeMs } })
  const ev = (expr) => cdp.evaluate(expr)
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false })
  await newSession()
  await ev(`window.__yanStore.getState().patchSettings({ panelMotionMs: ${MS}, reduceMotion: false, workspaceTiles: true })`)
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
    rightPanelChecks(name, r, name === '右栏打开')
    if (name === '右栏收起') symmetric({ name: '右栏打开', r: report.glide['右栏打开'] }, { name, r })
    await sleep(300)
  }
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1900, height: 1000, deviceScaleFactor: 1, mobile: false })
  await sleep(900)
  for (const [name, action] of [['宽窗右栏打开', toggle], ['宽窗右栏收起', toggle]]) {
    const r = await ev(PROBE(action))
    report.glide[name] = r
    check(`${name}：消息列有移动`, r.range > 40, r)
    rightPanelChecks(name, r, name === '宽窗右栏打开')
    check(`${name}：回到最新消息按钮始终与输入框右缘对齐`, r.jumpButtonGap !== null && r.jumpButtonGap <= 4, r)
    if (name === '宽窗右栏收起') symmetric({ name: '宽窗右栏打开', r: report.glide['宽窗右栏打开'] }, { name, r })
    await sleep(300)
  }
  check('至少有一组开合让消息列移动', Object.values(report.glide).some((r) => r.range > 40), report.glide)
  // 快速反向：打开到一半又收起，再在收起一半时打开
  for (const name of ['打开中途收起', '收起中途打开']) {
    if (name === '收起中途打开') { await ev(toggle); await sleep(900) }
    const r = await ev(PROBE(`${toggle}; setTimeout(() => { ${toggle} }, 140)`, 1000))
    report.glide[name] = r
    check(`${name}：有效样本足够，正文左右不被裁、面板看得见时不压正文`, r.valid >= 30 && r.panelSamples > 0 && r.clip !== null && r.clip <= 1 && r.clipLeft <= 1 && r.underPanel !== null && r.underPanel <= 1, r)
    check(`${name}：从当前透明度接着走，没有闪到起点或终点`, r.opJump <= 0.35, { opJump: r.opJump, timeline: r.timeline })
    const reopened = name === '收起中途打开'
    check(`${name}：确实发生了淡变，并回到正确终态（${reopened ? '面板完全不透明、inline' : '面板已卸载'}）`, r.fadeFrames >= 2 && (reopened ? r.end.docked && r.end.op === 1 && r.end.panel === 'inline' : !r.end.docked && r.end.panel === 'closed'), { fadeFrames: r.fadeFrames, start: r.start, end: r.end, timeline: r.timeline })
    await sleep(500)
  }
  if (await ev(panelOpen)) { await ev(toggle); await sleep(900) }
  // 自动让位：1000px、侧栏 288 时打开单列右栏，侧栏先淡出让位、右栏再挂成 inline；关闭时右栏卸载后侧栏才回来；全程不出现 Sheet
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1000, height: 1000, deviceScaleFactor: 1, mobile: false })
  await sleep(600)
  if (await ev(`document.querySelector('.v3-root').dataset.side !== 'open'`)) { await ev(`window.__yanUiV3.getState().setSidebarOpen(true)`); await sleep(900) }
  if (await ev(panelOpen)) { await ev(toggle); await sleep(900) }
  for (const [name, opening] of [['自动让位：打开', true], ['自动让位：收起', false]]) {
    const r = await ev(PROBE(toggle, 1100))
    report.glide[name] = r
    const order = r.timeline.join(' ')
    const sideGoneAt = r.timeline.findIndex((x) => x.split(':')[1].startsWith('closed'))
    const dockedAt = r.timeline.findIndex((x) => x.includes('/docked/'))
    const undockedAt = r.timeline.findIndex((x, k) => k && !x.includes('/docked/'))
    const sideBackAt = r.timeline.findIndex((x, k) => k && x.split(':')[1].startsWith('open'))
    check(`${name}：全程不出现 Sheet`, r.sheetFrames === 0, { order })
    check(`${name}：${opening ? '侧栏让完位后右栏才挂出' : '右栏卸载后侧栏才回来'}`, opening ? sideGoneAt >= 0 && dockedAt >= sideGoneAt : undockedAt > 0 && sideBackAt >= undockedAt, { order })
    check(`${name}：正文不被裁、面板看得见时不压正文`, r.valid >= 30 && r.panelSamples > 0 && r.clip !== null && r.clip <= 1 && r.clipLeft <= 1 && r.underPanel !== null && r.underPanel <= 1, r)
    await sleep(800)
  }
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1900, height: 1000, deviceScaleFactor: 1, mobile: false })
  await sleep(600)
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
}
