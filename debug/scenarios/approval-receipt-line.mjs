import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const meta = { description: '消息流审批回执：拒绝一次审批后，回执图标与上方步骤图标对齐、可展开看原因，截图，不调用模型' }

export default async function run({ cdp, box, waitFor, check, report, sleep, newSession, shot }) {
  const ev = (expr) => cdp.evaluate(expr)
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1100, height: 760, deviceScaleFactor: 2, mobile: false })
  await newSession(box.projects[0] ?? box.project)
  const project = box.projects?.[0] ?? box.project
  const cmdFile = join(project, 'receipt-cmds.json')
  writeFileSync(cmdFile, JSON.stringify(['echo first', 'rm -rf ../receipt-victim-dir', 'echo after']))
  await ev(`window.__yanStore.getState().send(${JSON.stringify(`CMDFILE=${cmdFile} 回执对齐`)})`)
  await waitFor(`window.__yanStore.getState().approvals.length > 0`, 30000, 50)
  await sleep(300)
  await ev(`document.querySelector('[data-testid="v3-ask-pill"][data-kind="approval"]')?.click()`)
  await sleep(150)
  check('待审批盾牌能在原处回看命令', await ev(`document.querySelector('.v3-approval-history-detail')?.textContent.includes('rm -rf ../receipt-victim-dir')`))
  await ev(`(() => { const s = window.__yanStore.getState(); void s.answerApproval(s.approvals[0].id, 'deny') })()`)
  await waitFor(`!!document.querySelector('[data-testid="v3-turn-approval-line"]')`, 30000, 50)
  await sleep(1200)
  const line = await ev(`(() => {
    const el = document.querySelector('[data-testid="v3-turn-approval-line"]')
    const head = document.querySelector('[data-testid="v3-process-toggle"], [data-testid="v3-turn-fold-toggle"]')
    const x = (n) => n ? Math.round(n.getBoundingClientRect().left * 10) / 10 : null
    return { line: x(el.querySelector('.ui-card__status-icon')), head: x(head?.querySelector('.v3-process-count') ?? head), toggle: !!el.querySelector('[aria-expanded]') || el.hasAttribute('aria-expanded') }
  })()`)
  report.line = line
  check('折叠时的审批行与过程行左对齐（±1px）', line.head !== null && Math.abs(line.head - line.line) <= 1, line)
  check('折叠时的审批行可展开', line.toggle, line)
  await shot('line')
  if (line.toggle) {
    await ev(`(() => { const el = document.querySelector('[data-testid="v3-turn-approval-line"]'); (el.querySelector('[aria-expanded]') ?? el).click() })()`)
    await sleep(500)
    report.lineBody = await ev(`document.querySelector('[data-testid="v3-turn-approval-body"]')?.innerText ?? ''`)
    check('审批行展开后列出原因', report.lineBody.includes('rm -rf ../receipt-victim-dir'), report.lineBody)
    await shot('line-open')
  }
  await ev(`document.querySelector('[data-testid="v3-process-toggle"], [data-testid="v3-turn-fold-toggle"]')?.click()`)
  await sleep(800)
  const tap = async (selector) => {
    const at = await ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: b.left + Math.min(40, b.width / 2), y: b.top + b.height / 2 } })()`)
    if (!at) return false
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.call('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 })
    return true
  }
  await ev(`document.querySelector('[data-testid="v3-process-toggle"][aria-expanded="false"]')?.click()`)
  await sleep(800)
  report.groupAttrs = await ev(`(() => { const g = document.querySelector('[data-testid="v3-step-group"]'); return g ? [...g.attributes].map((a) => a.name + '=' + a.value).join(' ') : null })()`)
  await ev(`document.querySelector('[data-testid="v3-step-group"][aria-expanded="false"]')?.click()`)
  await sleep(600)
  report.groupAfter = await ev(`document.querySelector('[data-testid="v3-step-group"]')?.getAttribute('aria-expanded')`)
  const hasReceipt = await waitFor(`!!document.querySelector('[data-testid="v3-approval-receipt"]')`, 10000, 50).then(() => true, () => false)
  if (!hasReceipt) {
    report.body = await ev(`document.querySelector('[data-testid="v3-process"]')?.outerHTML.replace(/<svg[\\s\\S]*?<\\/svg>/g, '').slice(0, 6000)`)
    check('展开后出现步骤内回执', false, report.groupAttrs)
    return
  }
  await sleep(600)
  const geo = await ev(`(() => {
    const receipt = document.querySelector('[data-testid="v3-approval-receipt"]')
    const stepIcon = receipt.parentElement.querySelector('[data-testid="v3-step"] .ui-collapsible__icon, [data-testid="v3-step"] svg')
    const receiptIcon = receipt.querySelector('.ui-card__status-icon')
    const x = (el) => el ? Math.round(el.getBoundingClientRect().left * 10) / 10 : null
    return { stepIcon: x(stepIcon), receiptIcon: x(receiptIcon), toggle: !!receipt.querySelector('button[aria-expanded]') }
  })()`)
  report.geo = geo
  check('回执图标与步骤图标左对齐（±1px）', geo.stepIcon !== null && Math.abs(geo.stepIcon - geo.receiptIcon) <= 1, geo)
  check('回执可展开', geo.toggle, geo)
  await shot('receipt')
  if (geo.toggle) {
    await ev(`document.querySelector('[data-testid="v3-approval-receipt"] button[aria-expanded]').click()`)
    await sleep(400)
    const body = await ev(`document.querySelector('[data-testid="v3-approval-receipt-body"]')?.innerText ?? ''`)
    report.body = body
    check('展开后列出原因', body.includes('rm -rf ../receipt-victim-dir'), body)
    await shot('receipt-open')
  }
}
