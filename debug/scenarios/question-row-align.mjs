export const meta = { description: '消息流提问行：作答后展开过程，提问行图标与普通步骤图标同样距行首 6px（无前置箭头），截图，不调用模型' }

export default async function run({ cdp, box, waitFor, check, report, sleep, newSession, shot }) {
  const ev = (expr) => cdp.evaluate(expr)
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1100, height: 760, deviceScaleFactor: 2, mobile: false })
  await newSession(box.projects?.[0] ?? box.project)
  await ev(`window.__yanStore.getState().send('QUESTION 提问行对齐')`)
  await waitFor(`!!document.querySelector('[data-testid="v3-question"] .v3-qoption-row, [data-testid="v3-question"] .v3-qoption')`, 30000, 50)
  await sleep(400)
  await ev(`document.querySelector('[data-testid="v3-question"] .v3-qoption-row, [data-testid="v3-question"] .v3-qoption').click()`)
  await waitFor(`(() => { const s = window.__yanStore.getState(); return !!s.session && !s.session.isAgentRunning && !s.session.isStreaming })()`, 30000, 100)
  await sleep(1000)
  for (let i = 0; i < 3; i += 1) {
    await ev(`document.querySelector('[data-testid="v3-turn-fold-toggle"][aria-expanded="false"], [data-testid="v3-process-toggle"][aria-expanded="false"]')?.click()`)
    await sleep(600)
  }
  const geo = await ev(`(() => {
    const row = document.querySelector('.v3-qrow')
    if (!row) return null
    const trigger = row.querySelector('.ui-collapsible__trigger')
    const icon = row.querySelector('.ui-collapsible__icon')
    return { inset: Math.round((icon.getBoundingClientRect().left - trigger.getBoundingClientRect().left) * 10) / 10, chevron: !!row.querySelector('.ui-collapsible__head .ui-collapsible__chevron') }
  })()`)
  report.geo = geo
  check('提问行存在', !!geo, geo)
  check('提问行图标距行首 6px，与步骤行一致', !!geo && Math.abs(geo.inset - 6) <= 0.5 && !geo.chevron, geo)
  await shot('question-row')
  await ev(`document.querySelector('.v3-qrow .ui-collapsible__trigger')?.click()`)
  await sleep(500)
  check('点击整行可展开详情', await ev(`!!document.querySelector('.v3-qrow [data-testid$="-detail"]')`))
  const text = await ev(`(() => { const r = document.querySelector('.v3-qrow'); const label = r.querySelector('.v3-qrow-q').getBoundingClientRect().left; const q = r.querySelector('.v3-qrow-question').getBoundingClientRect().left; return { label: Math.round(label * 10) / 10, detail: Math.round(q * 10) / 10 } })()`)
  report.text = text
  check('展开详情与行标题文字左对齐（±1px）', Math.abs(text.label - text.detail) <= 1, text)
  await shot('question-row-open')
}
