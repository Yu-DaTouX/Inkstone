import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const meta = { description: '在 A 会话里收到 B 会话的审批卡：卡片上方有来源行写着 B 的会话名，B 自己的会话里没有；顺带截 C 会话提问时 A 看到的样子' }

export default async function run({ cdp, box, waitFor, check, report, sleep, newSession, shot, log, state }) {
  const ev = (expr) => cdp.evaluate(expr)
  const approvalFile = join(box.project, 'cross-approval.json')
  const questionFile = join(box.project, 'cross-question.json')
  writeFileSync(approvalFile, JSON.stringify([
    { name: 'bash', args: { command: 'exit 0  # 场景演示\ngit push demo-origin main --force', description: '把整理过的历史推到远端' } }
  ]))
  writeFileSync(questionFile, JSON.stringify([
    { name: 'question', args: { question: '更新说明要按什么顺序写？', options: ['按功能分组', '按提交时间'] } }
  ]))
  await state(`s.patchSettings({ lang: 'zh-CN', theme: '${process.env.LT_THEME ?? 'dark'}' })`)
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
  const where = () => ev(`(() => {
    const s = window.__yanStore.getState()
    const dock = document.querySelector('[data-ask-dock]')
    return { current: s.session?.sessionId, approvals: s.approvals.map((a) => a.sessionId), ui: s.uiRequests.length, dock: !!dock, approval: !!dock?.querySelector('.v3-approval'), question: !!dock?.querySelector('.v3-qcard'), origin: dock?.querySelector('[data-testid="v3-approval-origin"]')?.textContent ?? null }
  })()`)

  await newSession()
  await sleep(500)
  await ev(`window.__yanStore.getState().send(${JSON.stringify(`TOOLFILE=${approvalFile} 整理发布分支`)})`)
  await waitFor(`!!document.querySelector('[data-ask-dock] .v3-approval')`, 60000, 50)
  await ev(`window.__yanStore.getState().renameSession('整理发布分支')`)
  await sleep(800)
  await shot('b-own-approval')
  report.bOwn = await where()

  await newSession()
  await sleep(500)
  await ev(`window.__yanStore.getState().send(${JSON.stringify('你好')})`)
  await sleep(1500)
  await ev(`window.__yanStore.getState().renameSession('写周报')`)
  await sleep(1500)
  report.aSeesB = await where()
  log('A 会话', report.aSeesB)
  await shot('a-sees-b-approval')
  check('A 会话里看得到 B 的审批卡', report.aSeesB.approval === true, report.aSeesB)
  check('卡片上方有来源行写着 B 会话名', !!report.aSeesB.origin?.includes('整理发布分支'), report.aSeesB)
  check('B 自己的会话里没有来源行', report.bOwn.origin === null, report.bOwn)
  await state(`(() => { const x = s.approvals[0]; if (x) void s.answerApproval(x.id, 'deny') })()`)
  await sleep(1000)

  await newSession()
  await sleep(500)
  await ev(`window.__yanStore.getState().send(${JSON.stringify(`TOOLFILE=${questionFile} 写更新说明`)})`)
  await waitFor(`!!document.querySelector('[data-ask-dock] .v3-qcard')`, 60000, 50)
  await sleep(800)
  await shot('c-own-question')
  await newSession()
  await sleep(500)
  await ev(`window.__yanStore.getState().send(${JSON.stringify('你好')})`)
  await sleep(3000)
  report.aSeesC = await where()
  log('A 会话（C 在提问）', report.aSeesC)
  await shot('a-sees-c-question')
}
