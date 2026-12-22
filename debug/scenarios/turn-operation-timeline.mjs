import { click, hover, hoverAt, press, rect, typeText } from '../lib/review-kit.mjs'

export const meta = { description: '操作条悬停单步，点击后在右栏显示整个会话轨迹并定位轮次；全程用夹具' }

export default async function run({ cdp, newSession, waitFor, check, shot }) {
  const ev = (code) => cdp.evaluate(code)
  await newSession()
  await ev(`window.__yanStore.getState().patchSettings({theme:'dark',lang:'zh-CN',workspaceTiles:false,promptSuggestions:false})`)
  const now = Date.now()
  const msg = (id, role, text, extra = {}) => ({ id, role, text, timestamp: now - 10000, ...extra })
  const call = (id, name, args, extra = {}) => ({ id, name, args, status: 'ok', output: 'Fixture', ...extra })
  const messages = Array.from({ length: 42 }, (_, i) => [msg(`u-${i}`, 'user', `历史问题 ${i}`), msg(`a-${i}`, 'assistant', `历史回答 ${i}`)]).flat()
  messages.push(
    msg('timeline-user', 'user', '检查操作轨迹'),
    msg('timeline-think', 'assistant', '', { thinking: '确认记录顺序。', thinkingMs: 3000, elapsedMs: 783000 }),
    msg('timeline-first', 'assistant', '', { toolCalls: [
      call('wrapper', 'bash', { command: 'yan office excel' }),
      call('nested-failure', 'bash', { command: 'npm run lint:css', description: '检查样式' }, { parentToolCallId: 'wrapper', status: 'error', startedAt: now - 9000, endedAt: now - 7000, output: 'Fixture: invalid property' }),
      call('read-retry', 'read', { path: 'notes.txt' }, { status: 'error', output: 'Fixture: unavailable' })
    ] }),
    msg('timeline-next', 'assistant', '', { toolCalls: [call('read-ok', 'read', { path: 'notes.txt' }, { startedAt: now - 4000, endedAt: now - 3670 })] }),
    msg('timeline-reply', 'assistant', '操作结束。', { thinking: '确认最终状态。', elapsedMs: 800000 })
  )
  await ev(`window.__yanStore.setState(s => ({messages:${JSON.stringify(messages)}, session:{...s.session,isAgentRunning:false,isStreaming:false},switchLoading:false}))`)

  const toggle = '[data-testid="v3-operation-timeline-toggle"]'
  const tip = '[data-testid="v3-operation-entry"]'
  const rail = '[data-testid="trace-pane"]'
  const search = '[data-testid="trace-search"] input'
  const row = '[data-testid="trace-event"]'
  const failure = 'button[data-testid="v3-turn-failed"]'
  const nested = '[data-tool-call-id="nested-failure"]'
  const composer = '[data-testid="composer-input"]'
  const strip = `${toggle} [data-testid="v3-process-strip"]`
  const count = `${toggle} [data-testid="v3-turn-actions"]`
  const red = `${strip} [data-kind="fail"]`
  const exists = (selector) => `!!document.querySelector(${JSON.stringify(selector)})`
  const textOf = (selector) => `document.querySelector(${JSON.stringify(selector)})?.textContent`
  const hittable = (selector) => `(() => {
    const el = document.querySelector(${JSON.stringify(selector)}), r = el?.getBoundingClientRect()
    return !!r && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
  })()`
  // 会话区还在滚动时点击会落空，等目标连续 10 帧不动
  const bring = (selector) => ev(`(async () => {
    const el = document.querySelector(${JSON.stringify(selector)})
    el?.scrollIntoView({ block: 'center' })
    for (let still = 0, frame = 0, last = null; el && still < 10 && frame < 240; frame++) {
      await new Promise((done) => requestAnimationFrame(done))
      const { top } = el.getBoundingClientRect()
      still = top === last ? still + 1 : 0
      last = top
    }
  })()`)

  await waitFor(hittable(red), 8000)
  await click(cdp, composer)
  await waitFor(hittable(red), 4000)
  const hit = await rect(cdp, red)
  await hoverAt(cdp, hit.x - hit.w / 4, hit.y)
  await waitFor(`${textOf(tip)}?.includes('检查样式')`, 3000)
  check('色块悬停只提示一步，不展开列表或抢输入焦点', await ev(`!(${exists(rail)}) && document.activeElement.matches(${JSON.stringify(composer)}) && !${textOf(tip)}.includes('notes.txt') && ${textOf(tip)}.includes('2s')`))
  await shot('operation-entry-dark')
  await hoverAt(cdp, hit.x + hit.w * 0.38, hit.y)
  await waitFor(`${textOf(tip)}?.includes('notes.txt')`, 3000)
  check('同一红色段内滑到另一操作，缺耗时显示横线', await ev(`${textOf(tip)}.includes('—') && !${textOf(tip)}.includes('检查样式')`))
  await hover(cdp, count)
  await waitFor(`!(${exists(tip)})`, 3000)
  check('悬停操作数不打开右栏', await ev(`!(${exists(rail)})`))
  await click(cdp, count)
  const selected = `${rail} [data-testid="trace-round"][data-selected="true"]`
  await waitFor(hittable(selected), 5000)
  check('点操作数在右栏打开轨迹并定位第 43 轮', await ev(`${textOf(selected)}?.startsWith('第 43 轮') && document.querySelector('#rp-tab-trace')?.getAttribute('aria-selected') === 'true'`))
  const thinkingRow = `${rail} ${row}[data-kind="thinking"]`
  await waitFor(`document.querySelectorAll(${JSON.stringify(thinkingRow)}).length === 2`, 3000)
  const times = await ev(`[...document.querySelectorAll(${JSON.stringify(thinkingRow)})].map(el => el.querySelector('.rp-trace-duration').textContent)`)
  check('思考行显示单步耗时 3s；没记录的留空，不用 13 分钟累计值', times.join() === '3s,', times)
  check('同一消息的正文不显示思考耗时或回合累计时长', await ev(`[...document.querySelectorAll(${JSON.stringify(`${rail} ${row}[data-kind="assistant"]`)})].some(el => el.textContent.includes('操作结束。') && el.querySelector('.rp-trace-duration').textContent === '')`))
  await shot('session-trace-dark')
  await click(cdp, search)
  await typeText(cdp, '历史回答 9')
  await waitFor(`${textOf(row)}?.includes('历史回答 9')`, 3000)
  check('轨迹可搜索点开轮次之外的历史消息', await ev(`document.querySelectorAll(${JSON.stringify(row)}).length === 1`))
  await ev(`(() => { const el = document.querySelector(${JSON.stringify(search)}); el.focus(); el.select() })()`)
  await press(cdp, 'Backspace')
  await click(cdp, '[data-testid="trace-filter-failed"]')
  await waitFor(`document.querySelectorAll(${JSON.stringify(`${row}[data-failed="true"]`)}).length === 2`, 3000)
  const nestedRow = `${row}[data-depth="1"][data-failed="true"]`
  await click(cdp, nestedRow)
  await waitFor(exists(`${nested}.msg-located[aria-expanded="true"]`), 4000)
  check('右栏失败过滤保留子调用，点击展开原报错', await ev(`document.querySelector(${JSON.stringify(nested)}).closest('.v3-step').textContent.includes('invalid property')`))

  await waitFor(`!(${exists(`${nested}.msg-located`)})`, 4000)
  await bring(failure)
  await waitFor(hittable(failure), 4000)
  await click(cdp, failure)
  await waitFor(exists(`${nested}.msg-located[aria-expanded="true"]`), 4000)
  check('原失败入口仍定位未被重试覆盖的失败', await ev(`!!document.activeElement.closest(${JSON.stringify(nested)})`))

  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 720, height: 720, deviceScaleFactor: 1, mobile: false })
  await ev(`window.__yanStore.getState().patchSettings({theme:'light'})`)
  await waitFor(`innerWidth <= 760 && getComputedStyle(document.documentElement).colorScheme.includes('light') && document.documentElement.dataset.rpSheetOpen === '1'`, 4000)
  check('浅色窄窗轨迹不横向溢出', await ev(`(() => { const el=document.querySelector(${JSON.stringify(rail)}); return el.scrollWidth <= el.clientWidth + 1 })()`))
  await shot('session-trace-light-narrow')
  const firstSession = await ev(`window.__yanStore.getState().session.sessionId`)
  await newSession()
  await waitFor(`s.session?.sessionId && s.session.sessionId !== ${JSON.stringify(firstSession)} && !s.switchLoading`, 6000)
  check('切换会话后不保留旧轮次与记录', await ev(`!document.querySelector(${JSON.stringify(rail)})?.textContent.includes('检查样式') && !(${exists(selected)})`))
}
