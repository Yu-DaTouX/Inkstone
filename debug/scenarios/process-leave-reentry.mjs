export const meta = { description: '回合结束归位动画未播完时同一回合重新进入运行态，再结束：归位后不残留动画、旧高度或半透明' }

export default async function run({ cdp, box, sleep, check, report, log, autoApprove, newSession, turn }) {
  const ev = (expression) => cdp.evaluate(expression)
  await autoApprove()
  await newSession(box.project)
  await turn('MANYTOOLS 先跑一批工具', { timeout: 120000 })
  await sleep(1500)
  const setRunning = (value) => ev(`window.__yanStore.setState((s) => ({ session: { ...s.session, isAgentRunning: ${value}, isStreaming: false } }))`)
  const state = () => ev(`(() => {
    const stream = document.querySelector('.v3-stream')
    const msg = [...stream.querySelectorAll('.v3-msg.assistant')].at(-1)
    const fold = msg.querySelector('[data-testid="v3-turn-fold"]')
    const area = fold ?? msg.querySelector('[data-testid="v3-spread"]')
    const rect = area.getBoundingClientRect()
    const glides = stream.getAnimations({ subtree: true }).filter((a) => !a.animationName && !a.transitionProperty && a.effect?.getComputedTiming().iterations === 1)
    return { fold: !!fold, top: Math.round(rect.top - stream.getBoundingClientRect().top), h: Math.round(rect.height), msgH: Math.round(msg.getBoundingClientRect().height), alpha: Number(getComputedStyle(area).opacity) * Number(getComputedStyle(msg).opacity), glides: glides.length }
  })()`)

  const settled = await state()
  await setRunning(true)
  await sleep(500)
  const live = await state()
  await setRunning(false)
  await sleep(40)
  const firstEnd = await state()
  await setRunning(true)
  await sleep(120)
  const reentered = await state()
  await setRunning(false)
  await sleep(40)
  const secondEnd = await state()
  await sleep(1200)
  const final = await state()
  report.case = { settled, live, firstEnd, reentered, secondEnd, final }
  log('leave-reentry', report.case)
  check('进入运行态时过程区展开，结束后换回折叠行（场景前提）', settled.fold && !live.fold && live.h > settled.h + 100 && firstEnd.fold, report.case)
  check('第一次结束 40ms 时归位动画仍在播（场景前提）', firstEnd.glides > 0, report.case)
  check('重新进入运行态后过程区重新展开，高度与第一次一致', !reentered.fold && Math.abs(reentered.h - live.h) <= 2, report.case)
  check('再次结束后没有残留动画、旧高度或半透明', final.fold && final.glides === 0 && final.alpha === 1 && Math.abs(final.h - settled.h) <= 2 && Math.abs(final.msgH - settled.msgH) <= 2 && Math.abs(final.top - settled.top) <= 2, report.case)
}
