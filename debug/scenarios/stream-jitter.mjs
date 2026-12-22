export const meta = { description: '流式回合的跳动与闪烁：假模型 FLOW，逐帧记录过程区高度、思考行/活动行位置与存在、答复首段位置、滚动位置，并列出布局位移来源；另测短答复与 6/16 步过程区的回合结束归位，不调用模型' }
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

const PROBE = `(() => {
  const f = window.__jit = { t0: performance.now(), frames: [], shifts: [], marks: [] }
  const now = () => Math.round(performance.now() - f.t0)
  const cls = (n) => { const el = n && n.nodeType === 1 ? n : n && n.parentElement; return el ? (typeof el.className === 'string' ? el.className.split(' ')[0] : el.tagName) : String(n) }
  new PerformanceObserver((list) => { for (const e of list.getEntries()) f.shifts.push({ t: Math.round(e.startTime - f.t0), v: +e.value.toFixed(4), src: (e.sources || []).slice(0, 3).map((s) => cls(s.node) + ' dy=' + Math.round(s.currentRect.top - s.previousRect.top)) }) } ).observe({ type: 'layout-shift' })
  const tick = () => {
    const stream = document.querySelector('.v3-stream')
    const msgs = stream ? stream.querySelectorAll('.v3-msg.assistant') : []
    const msg = msgs[msgs.length - 1]
    const base = stream ? stream.getBoundingClientRect().top : 0
    const rel = (el) => el ? Math.round(el.getBoundingClientRect().top - base) : null
    const proc = msg ? msg.querySelector('[data-testid="v3-process"]') : null
    const head = proc ? proc.querySelector('.v3-process-head') : null
    const body = proc ? proc.querySelector('.v3-process-body') : null
    const act = msg ? msg.querySelector('.v3-act') : null
    const seg = msg ? msg.querySelector('.v3-seg') : null
    // 结束时的滑落补偿（glideSettle）把 transform 加在段内的 .v3-para 上，.v3-seg 自己的布局框不含子元素变换，屏上位置要读可见的正文
    const vis = seg ? seg.querySelector(':scope > .v3-para') ?? seg.firstElementChild : null
    const cs = act ? getComputedStyle(act) : null
    if (seg && !f.segHtml) f.segHtml = seg.outerHTML.slice(0, 600)
    f.frames.push({ t: now(), st: stream ? Math.round(stream.scrollTop) : null, sh: stream ? stream.scrollHeight : null, proc: rel(proc), procH: proc ? Math.round(proc.getBoundingClientRect().height) : null, open: proc ? proc.hasAttribute('data-open') : null, live: proc ? proc.hasAttribute('data-live') : null, head: rel(head), bodyH: body ? Math.round(body.getBoundingClientRect().height) : null, minH: body ? body.style.minHeight : null, stage: body ? body.dataset.stage ?? '' : null, act: rel(act), actOp: cs ? +cs.opacity : null, seg: rel(seg), vis: rel(vis), segH: seg ? Math.round(seg.getBoundingClientRect().height) : null, msgH: msg ? Math.round(msg.getBoundingClientRect().height) : null })
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  const st = window.__yanStore
  let running = false
  st.subscribe((s) => { const r = !!(s.session && (s.session.isStreaming || s.session.isAgentRunning)); if (r !== running) { running = r; f.marks.push({ t: now(), kind: r ? 'run' : 'done' }) } const last = s.messages[s.messages.length - 1]; const tl = !!(last && last.role === 'assistant' && last.thinkingLive); if (f.tl !== tl) { f.tl = tl; f.marks.push({ t: now(), kind: tl ? 'think' : 'think-end' }) } })
  return true
})()`

// 短答复（不满一屏，内容贴底）：记录用户气泡、过程区（运行中是过程卡，结束后是折叠行）与答复正文的屏上位置（含变换）
const SHORT_PROBE = `(() => {
  const f = window.__jitShort = { t0: performance.now(), frames: [], marks: [] }
  const now = () => Math.round(performance.now() - f.t0)
  const tick = () => {
    const stream = document.querySelector('.v3-stream')
    const base = stream ? stream.getBoundingClientRect().top : 0
    const rel = (el) => el ? Math.round(el.getBoundingClientRect().top - base) : null
    const alpha = (el) => { let v = 1; for (let n = el; n && n !== stream; n = n.parentElement) v *= Number(getComputedStyle(n).opacity); return el ? Math.round(v * 100) / 100 : null }
    const msg = stream ? [...stream.querySelectorAll('.v3-msg.assistant')].at(-1) : null
    const user = stream ? [...stream.querySelectorAll('.v3-msg.user')].at(-1) : null
    const fold = msg ? msg.querySelector('[data-testid="v3-turn-fold"]') : null
    const area = fold ?? (msg ? msg.querySelector('[data-testid="v3-spread"]') : null)
    const seg = msg ? [...msg.querySelectorAll('.v3-seg')].at(-1) : null
    const vis = seg ? seg.querySelector(':scope > .v3-para') ?? seg.firstElementChild : null
    f.frames.push({ t: now(), st: stream ? Math.round(stream.scrollTop) : null, sh: stream ? stream.scrollHeight : null, ch: stream ? stream.clientHeight : null, user: rel(user), userA: alpha(user), userH: user ? Math.round(user.getBoundingClientRect().height) : 0, area: rel(area), areaA: alpha(area), fold: !!fold, vis: rel(vis), segH: seg ? Math.round(seg.getBoundingClientRect().height) : null })
    if (!f.stop) requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  let running = false
  window.__yanStore.subscribe((s) => { const r = !!(s.session && (s.session.isStreaming || s.session.isAgentRunning)); if (r !== running) { running = r; f.marks.push({ t: now(), kind: r ? 'run' : 'done' }) } })
  return true
})()`

function rate(a, b, key) {
  return Math.abs(b[key] - a[key]) / Math.max(b.t - a.t, 16.7) * 16.7
}

export default async function run({ cdp, box, check, report, sleep, newSession, turn, autoApprove, runDir }) {
  const ev = (expr) => cdp.evaluate(expr)
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1500, height: 940, deviceScaleFactor: 1, mobile: false })
  await autoApprove()
  await newSession(box.projects[0] ?? box.project)
  await ev(PROBE)
  const trigger = process.env.JIT_TRIGGER ?? 'FLOW'
  await turn(trigger + ' 先看看项目，然后修复金额', { timeout: 120000 })
  await sleep(1500)
  const data = await ev('window.__jit')
  report.marks = data.marks
  console.log('SEGHTML ' + data.segHtml)
  const fr = data.frames
  const keys = ['st', 'sh', 'proc', 'procH', 'open', 'live', 'head', 'bodyH', 'minH', 'stage', 'act', 'actOp', 'seg', 'vis', 'segH', 'msgH']
  const changes = []
  fr.forEach((f, i) => {
    if (!i) return
    const p = fr[i - 1]
    const diff = keys.filter((k) => f[k] !== p[k]).map((k) => k + ':' + p[k] + '>' + f[k])
    if (diff.length) changes.push(f.t + 'ms ' + diff.join(' '))
  })
  console.log('MARKS ' + JSON.stringify(data.marks))
  console.log('SHIFTS ' + data.shifts.filter((s) => s.v > 0.0005).map((s) => s.t + 'ms v=' + s.v + ' ' + s.src.join(',')).join(' | '))
  console.log('FRAMES ' + fr.length)
  console.log('CHANGES\n' + changes.slice(0, 400).join('\n'))
  const actFlick = []
  fr.forEach((f, i) => { const p = fr[i - 1]; if (p && (f.act === null) !== (p.act === null)) actFlick.push(f.t + (f.act === null ? ' act removed' : ' act added')) })
  console.log('ACT ' + actFlick.join(' | '))
  report.shiftCount = data.shifts.length
  const flashes = []
  fr.forEach((f, i) => {
    if (i && fr[i - 1].seg === null && f.seg !== null) {
      const gone = fr.slice(i).find((g) => g.seg === null)
      if (gone && gone.t - f.t < 300) flashes.push(f.t + '>' + gone.t)
    }
  })
  check('过渡中的叙述不会在答复区闪现', flashes.length === 0, flashes)
  const steadyFor = (i) => {
    let j = i - 1
    while (j > 0 && fr[j - 1].procH === fr[i - 1].procH) j -= 1
    return fr[i - 1].t - fr[j].t
  }
  const shrinks = fr.map((f, i) => ({ f, i })).filter(({ f, i }) => i && f.live === true && fr[i - 1].live === true && f.procH !== null && fr[i - 1].procH !== null && f.procH < fr[i - 1].procH - 1)
  const hasty = shrinks.filter(({ i }) => steadyFor(i) < 1000)
  report.liveShrinks = shrinks.map(({ f, i }) => ({ t: f.t, by: fr[i - 1].procH - f.procH, steadyMs: steadyFor(i) }))
  check('直播期过程区不来回抖：高度稳定 1 秒以上才收回留白', hasty.length === 0, report.liveShrinks.slice(0, 5))
  // 回合真正结束以状态订阅记到的最后一个 done 为准（中途过程区 live 翻转、换段不算）；取其前 200ms 到后 1.2s 的逐帧样本
  const doneMark = data.marks.filter((m) => m.kind === 'done').at(-1)
  const endAt = doneMark ? fr.findIndex((f) => f.t >= doneMark.t - 200) : -1
  const endFrames = endAt < 0 ? [] : fr.slice(Math.max(1, endAt)).filter((f) => f.t <= doneMark.t + 1200)
  const pairs = endFrames.map((f) => ({ f, p: fr[fr.indexOf(f) - 1] })).filter(({ f, p }) => p && f.vis !== null && p.vis !== null)
  const steady = pairs.filter(({ f, p }) => f.st === p.st)
  let maxStep = 0
  for (const { f, p } of steady) maxStep = Math.max(maxStep, Math.abs(f.vis - p.vis))
  // 答复首段相对消息流顶部的位置就是屏上位置：贴底跟随带来的滚动也计入（用户看到的就是它）
  const screen = pairs.map(({ f, p }) => ({ t: f.t, d: f.vis - p.vis, box: f.seg - p.seg, st: f.st - p.st, sh: f.sh - p.sh }))
  const screenMaxStep = Math.max(0, ...screen.map((x) => Math.abs(x.d)))
  // 贴底跟随时正文本来就在逐帧上移，“跳”指超出这种连续运动的单帧位移：以结束前 200–800ms 的最大步长为基线
  const before = doneMark ? fr.map((f, i) => ({ f, p: fr[i - 1] })).filter(({ f, p }) => p && f.t >= doneMark.t - 800 && f.t < doneMark.t - 200 && f.vis !== null && p.vis !== null) : []
  const followStep = Math.max(0, ...before.map(({ f, p }) => Math.abs(f.vis - p.vis)))
  report.collapseMaxStepPx = maxStep
  report.collapseScreenMaxStepPx = screenMaxStep
  report.collapseFollowStepPx = followStep
  report.collapseLayoutBoxMaxStepPx = Math.max(0, ...screen.map((x) => Math.abs(x.box)))
  report.collapseSamples = { all: pairs.length, steadyScroll: steady.length, before: before.length, doneMark: doneMark?.t ?? null, liveEnd: fr.findLast((f, i) => i && fr[i - 1].live === true && f.live === false)?.t ?? null }
  console.log('DONE-WINDOW ' + screen.filter((x) => x.d || x.box || x.st || x.sh).map((x) => x.t + 'ms vis' + x.d + ' box' + x.box + ' st' + x.st + ' sh' + x.sh).join(' | '))
  check('捕获到真实的回合结束（状态订阅记到 done）', !!doneMark && endAt >= 0, report.collapseSamples)
  check('回合结束前后有足够的答复首段有效样本（≥ 20 帧）', pairs.length >= 20, report.collapseSamples)
  check('回合结束过程区收起时答复首段逐帧位移不超过 12px（滚动不变的帧）', pairs.length >= 20 && steady.length > 0 && maxStep <= 12, { maxStep, samples: report.collapseSamples })
  report.collapseScreenTop = screen.filter((x) => Math.abs(x.d) > 12).slice(0, 8)
  check('回合结束时答复首段屏上不跳：逐帧位移（含贴底跟随的滚动）不超过结束前跟随步长 + 12px', pairs.length >= 20 && before.length >= 5 && screenMaxStep <= followStep + 12, { screenMaxStep, followStep, big: report.collapseScreenTop })

  await newSession(box.projects[0] ?? box.project)
  await ev(SHORT_PROBE)
  await turn(trigger + ' SHORT 先看看项目，然后修复金额', { timeout: 120000 })
  await sleep(1500)
  const sd = await ev('(() => { const f = window.__jitShort; f.stop = true; return f })()')
  const sDone = sd.marks.filter((m) => m.kind === 'done').at(-1)
  const sfr = sd.frames
  const sWin = sDone ? sfr.map((f, i) => ({ f, p: sfr[i - 1] })).filter(({ f, p }) => p && f.t >= sDone.t - 200 && f.t <= sDone.t + 1200 && f.user !== null && p.user !== null && f.area !== null && p.area !== null && f.vis !== null && p.vis !== null) : []
  const fitted = sWin.length > 0 && sWin.every(({ f }) => f.sh <= f.ch + 1)
  const folded = sWin.some(({ p }) => !p.fold) && sWin.at(-1)?.f.fold === true
  // 答复逐行增高时贴底内容整体上推一行是流式既有的“高度直接到位”，屏上步长只算答复未增高的帧；
  // 相对答复正文的位移不受增高影响，所有帧都算，折叠与增高碰在同一帧时靠它抓
  const still = sWin.filter(({ f, p }) => f.segH === p.segH && f.st === p.st)
  const screenRate = Math.max(0, ...still.flatMap(({ f, p }) => [rate(p, f, 'user'), rate(p, f, 'area')]))
  const relRate = Math.max(0, ...sWin.map(({ f, p }) => Math.max(rate({ t: p.t, v: p.user - p.vis }, { t: f.t, v: f.user - f.vis }, 'v'), rate({ t: p.t, v: p.area - p.vis }, { t: f.t, v: f.area - f.vis }, 'v'))))
  const big = sWin.filter(({ f, p }) => Math.abs(f.user - p.user) > 12 || Math.abs(f.area - p.area) > 12).slice(0, 8).map(({ f, p }) => ({ t: f.t - sDone.t, user: f.user - p.user, area: f.area - p.area, vis: f.vis - p.vis, segH: f.segH - p.segH, fold: f.fold }))
  report.shortEnd = { doneMark: sDone?.t ?? null, samples: sWin.length, still: still.length, fitted, folded, screenRate: Math.round(screenRate * 10) / 10, relRate: Math.round(relRate * 10) / 10, big }
  console.log('SHORT-END ' + JSON.stringify(report.shortEnd))
  check('短答复：捕获到回合结束，内容不满一屏且过程卡换成了折叠行', !!sDone && sWin.length >= 20 && fitted && folded, report.shortEnd)
  check('短答复回合结束：用户气泡与过程区（折叠行）屏上逐帧位移不超过 12px（每 16.7ms，答复逐行增高的帧除外）', still.length >= 10 && screenRate <= 12, report.shortEnd)
  check('短答复回合结束：用户气泡与过程区相对答复正文逐帧位移不超过 12px（每 16.7ms）', sWin.length >= 20 && relRate <= 12, report.shortEnd)

  // 过程区较高时换成一行，位移可达一两屏：都要在归位时长内到位，看得见的内容不能一帧换位；答复瞬间给完时还没显示过，也走同一套
  for (const { name, steps, reply } of [
    { name: '6 步、答复瞬间给完', steps: 6, reply: '' },
    { name: '6 步、答复逐字流出', steps: 6, reply: 'SLOWREPLY ' },
    { name: '16 步、答复瞬间给完', steps: 16, reply: '' },
    { name: '16 步、答复逐字流出', steps: 16, reply: 'SLOWREPLY ' }
  ]) {
    const tools = join(runDir, 'jitter-steps-' + steps + '.json')
    writeFileSync(tools, JSON.stringify(Array.from({ length: steps }, (_, i) => ({ name: 'bash', args: { command: 'echo step ' + (i + 1), description: '第 ' + (i + 1) + ' 步' }, text: '第 ' + (i + 1) + ' 步，核对一处金额。' }))))
    await newSession(box.projects[0] ?? box.project)
    await ev(SHORT_PROBE)
    await turn(reply + 'TOOLFILE=' + tools.replaceAll('\\', '/') + ' 跑工具', { timeout: 120000 })
    await sleep(2600)
    const data = await ev('(() => { const f = window.__jitShort; f.stop = true; return f })()')
    const flip = data.frames.findIndex((f, i) => i && f.fold && !data.frames[i - 1].fold)
    const before = data.frames[flip - 1]
    const after = flip > 0 ? data.frames.slice(flip) : []
    const last = after.at(-1)
    // 答复显示后仍会逐行增高、把上方整体上推，到位时间按相对答复正文的位置算
    const offset = (f, key) => f.vis === null || f[key] === null ? null : f[key] - f.vis
    const settledMs = Math.max(0, ...['user', 'area'].map((key) => { const i = after.findLastIndex((f) => offset(f, key) === null || Math.abs(offset(f, key) - offset(last, key)) > 1); return i < 0 ? 0 : (after[i + 1] ?? last).t - after[0].t }))
    const jumps = !before ? [] : ['user', 'area'].flatMap((key) => [before, ...after].flatMap((f, i, all) => {
      const p = all[i - 1]
      if (!p || f.t - after[0].t > 600 || p[key] === null || f[key] === null || key === 'area' && !p.fold) return []
      const total = Math.abs(last[key] - before[key])
      const onScreen = f[key] < f.ch && f[key] + (key === 'user' ? f.userH : 20) > 0
      return onScreen && f[key + 'A'] > 0.2 && rate(p, f, key) > Math.max(12, total / 4) ? [{ key, t: f.t - after[0].t, by: f[key] - p[key], alpha: f[key + 'A'] }] : []
    }))
    const hiddenMs = after.length ? (after.find((f) => f.areaA > 0.5 && f.area > 0 && f.area < f.ch) ?? last).t - after[0].t : null
    const result = { samples: after.length, before: before && { user: before.user, area: before.area, vis: before.vis }, last: last && { user: last.user, area: last.area, vis: last.vis, userA: last.userA, areaA: last.areaA }, settledMs, hiddenMs, jumps: jumps.slice(0, 6) }
    ;(report.longEnd ??= {})[name] = result
    console.log('LONG-END ' + name + ' ' + JSON.stringify(result))
    check(name + '：过程区换成折叠行，前后样本足够', !!before && after.length >= 60 && last.userA === 1 && last.areaA === 1, result)
    check(name + '：用户气泡与折叠行 450ms 内到位', after.length >= 60 && settledMs <= 450, result)
    check(name + '：折叠行 250ms 内已在视口内看得清', hiddenMs !== null && hiddenMs <= 250, result)
    check(name + '：看得见的内容不在一帧内换位', after.length >= 60 && jumps.length === 0, result)
  }
}
