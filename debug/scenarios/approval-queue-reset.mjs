import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const meta = { description: '两张审批卡排队时，前一张的滚动、说明理由、已读状态不带到下一张；按钮换行时每行左右对齐（中英文、三种宽度）' }

export default async function run({ cdp, box, waitFor, check, report, sleep, newSession, shot, log, state }) {
  const ev = (expr) => cdp.evaluate(expr)
  const long = Array.from({ length: 14 }, (_, i) => `echo 第 ${i + 1} 行  # 场景演示`).join('\n')
  const fileB = join(box.project, 'bleed-b.json')
  const fileC = join(box.project, 'bleed-c.json')
  writeFileSync(fileB, JSON.stringify([{ name: 'bash', args: { command: `exit 0  # 场景演示\n${long}\ngit push demo-origin main --force`, description: '推到远端' } }]))
  writeFileSync(fileC, JSON.stringify([{ name: 'bash', args: { command: `exit 0  # 场景演示\n${long}\n${long}\ngit push demo-origin release --force`, description: '推发布分支' } }]))
  await state(`s.patchSettings({ lang: 'zh-CN', theme: '${process.env.LT_THEME ?? 'dark'}' })`)
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
  const look = () => ev(`(() => {
    const s = window.__yanStore.getState()
    const card = document.querySelector('[data-ask-dock] .v3-approval')
    const body = card?.querySelector('.v3-approval-body')
    return { n: s.approvals.length, first: s.approvals[0]?.detail?.slice(-30), scrollTop: body?.scrollTop ?? null, scrollMax: body ? body.scrollHeight - body.clientHeight : null, onceDisabled: card?.querySelector('[data-testid="v3-approval-once"]')?.disabled ?? null, feedback: !!card?.querySelector('textarea') }
  })()`)

  await newSession(); await sleep(400)
  await ev(`window.__yanStore.getState().send(${JSON.stringify(`TOOLFILE=${fileB} 推远端`)})`)
  await waitFor(`window.__yanStore.getState().approvals.length >= 1`, 60000, 50)
  await newSession(); await sleep(400)
  await ev(`window.__yanStore.getState().send(${JSON.stringify(`TOOLFILE=${fileC} 推发布`)})`)
  await waitFor(`window.__yanStore.getState().approvals.length >= 2`, 60000, 50)
  await newSession(); await sleep(400)
  await ev(`window.__yanStore.getState().send('你好')`)
  await sleep(2500)
  report.start = await look(); log('开始', report.start)
  await ev(`(() => { const b = document.querySelector('[data-ask-dock] .v3-approval-body'); b.scrollTop = b.scrollHeight; b.dispatchEvent(new Event('scroll')) })()`)
  await sleep(600)
  report.scrolled = await look(); log('第一张滚到底', report.scrolled)
  await shot('first-scrolled')
  await ev(`document.querySelector('[data-testid="v3-approval-feedback-open"]')?.click()`)
  await sleep(400)
  await ev(`(() => { const t = document.querySelector('[data-ask-dock] .v3-approval textarea'); if (!t) return; const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, '只给第一张的理由'); t.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await sleep(300)
  await state(`(() => { const x = s.approvals[0]; if (x) void s.answerApproval(x.id, 'deny') })()`)
  await sleep(1200)
  report.second = await look(); log('第二张', report.second)
  await shot('second-card')
  check('第二张卡的滚动从头开始', report.second.scrollTop === 0, report.second)
  check('第二张卡没读完前「允许一次」不可点', report.second.onceDisabled === true, report.second)
  check('第一张的说明理由框没带过来', report.second.feedback === false, report.second)
  for (const lang of ['zh-CN', 'en-US']) for (const w of [1100, 1280, 1440]) {
    await state(`s.patchSettings({ lang: '${lang}' })`)
    await cdp.call('Emulation.setDeviceMetricsOverride', { width: w, height: 800, deviceScaleFactor: 1, mobile: false })
    await sleep(600)
    const rows = await ev(`(() => {
      const f = document.querySelector('[data-ask-dock] .v3-approval-foot')
      if (!f) return null
      const box = f.getBoundingClientRect()
      const byTop = new Map()
      for (const b of f.querySelectorAll('button')) {
        const r = b.getBoundingClientRect()
        const key = Math.round(r.top)
        const row = byTop.get(key) ?? { left: Infinity, right: -Infinity }
        row.left = Math.min(row.left, r.left); row.right = Math.max(row.right, r.right)
        byTop.set(key, row)
      }
      return [...byTop.values()].map((row) => ({ left: Math.round(row.left - box.left), right: Math.round(box.right - row.right) }))
    })()`)
    log('按钮行边距 ' + lang + ' ' + w, rows)
    check(`按钮每行左右对齐（${lang} ${w}）`, !!rows && rows.every((row) => Math.abs(row.left) <= 1 && Math.abs(row.right) <= 1), rows)
    await shot('foot-' + lang + '-' + w)
  }
}
