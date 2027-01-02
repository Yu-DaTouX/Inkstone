import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const meta = { description: '窄的时候标题还能看：本轮改动卡头、会话栏环境行和上下文数字（英文），以及小窗口里换引导步骤' }

/** 逐档收窄一个元素，每档跑一次检查，返回不合格的宽度 */
const sweep = (target, from, to, test) => `(async () => {
  const el = ${target}
  if (!el) return ['没找到']
  const old = el.style.width, bad = []
  for (let w = ${from}; w >= ${to}; w -= 10) {
    el.style.width = w + 'px'
    await new Promise((done) => setTimeout(done, 30))
    const why = (${test})(el)
    if (why) bad.push(w + 'px ' + why)
  }
  el.style.width = old
  return bad
})()`

const seen = (selector) => `[...document.querySelectorAll('${selector}')].filter((e) => e.getClientRects().length).at(-1)`

const CARD = `(card) => {
  const notes = card.querySelector('.v3-chg-notes')?.getBoundingClientRect(), count = card.querySelector('[data-testid=v3-turn-changes-summary]')
  if (!count) return '没有文件数'
  const box = count.getBoundingClientRect()
  if (count.scrollWidth > count.clientWidth + 1 && getComputedStyle(count).overflowX !== 'visible') return '文件数被截断'
  return box.top < notes.bottom - 1 && box.right > notes.right + 1 ? '文件数只露出一截' : ''
}`

const RAIL = `(rail) => {
  const visible = (selector) => [...rail.querySelectorAll(selector)].find((e) => e.getClientRects().length)
  const row = visible('[data-testid=wb-rail-environment]'), lead = [...row.querySelectorAll('.wb-tile-lead *')].filter((e) => !e.children.length && e.textContent.trim()).at(-1), icon = row.querySelector('.wb-env-sum-icon'), branch = row.querySelector('.wb-env-sum-name')
  const total = visible('.wb-ov-ctx-total')
  if (lead.getBoundingClientRect().right > icon.getBoundingClientRect().left + 0.5) return '标题压住分支图标'
  if (branch.scrollWidth > branch.clientWidth) return '分支名被截断'
  return total && total.getClientRects().length > 1 ? '上下文数字折成两行' : total && total.getBoundingClientRect().height > parseFloat(getComputedStyle(total).fontSize) * 2 ? '上下文数字折成两行' : ''
}`

export default async function run({ cdp, box, runDir, check, waitFor, sleep, newSession, turn, autoApprove }) {
  const shots = process.env.YAN_DEBUG_DEMO_SHOTS || runDir
  mkdirSync(shots, { recursive: true })
  const size = (width, height) => cdp.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  const click = (expr) => cdp.evaluate(`(${expr})?.click()`)
  await autoApprove()
  await size(1440, 900)
  await cdp.evaluate(`window.__yanStore.getState().patchSettings({ lang: 'en-US', theme: 'light' })`)
  await newSession(box.project)
  await turn('WRITES', { settleMs: 900 })
  writeFileSync(join(box.project, 'dirty.txt'), '1')
  await waitFor(`!!${seen('[data-testid=v3-turn-changes]')}`, 15000)
  const card = await cdp.evaluate(sweep(seen('[data-testid=v3-turn-changes]'), 560, 260, CARD))
  check('本轮改动卡头：文件数要么完整，要么整个收起', !card.length, card)

  await waitFor(`!!${seen('[data-testid=wb-rail-environment] .wb-env-sum-name')} && !!${seen('.wb-env-dirty')}`, 15000)
  const rail = await cdp.evaluate(sweep(seen('.wb-overview'), 320, 240, RAIL))
  check('会话栏：环境行不压字，分支名完整，上下文数字不折行', !rail.length, rail)
  await cdp.shot('narrow-rail', shots)

  await cdp.evaluate(`window.__yanStore.getState().openSettings('about')`)
  const entry = `document.querySelector('[data-testid=v3-about-onboarding]')`
  await waitFor(`!!${entry}`, 10000)
  await click(entry)
  await waitFor(`!!document.querySelector('.v3-ob-body')`, 10000)
  await size(700, 560)
  await sleep(500)
  await click(`document.querySelector('[data-testid=v3-ob-step-auth]')`)
  await sleep(400)
  await cdp.evaluate(`document.querySelector('.v3-ob-body').scrollTop = 9999`)
  await click(`document.querySelector('[data-testid=v3-ob-step-alerts]')`)
  await sleep(400)
  const step = await cdp.evaluate(`(() => { const body = document.querySelector('.v3-ob-body'), active = body.querySelector('.v3-ob-stage[data-active="1"]'), title = active.querySelector('h2').getBoundingClientRect(), box = body.getBoundingClientRect(); return { scrollTop: body.scrollTop, titleSeen: title.top >= box.top && title.bottom <= box.bottom, blank: Math.round(body.scrollHeight - active.scrollHeight - parseFloat(getComputedStyle(body).paddingTop) - parseFloat(getComputedStyle(body).paddingBottom)) } })()`)
  check('引导：小窗口里换一步，标题就在眼前，下面没有多余的空白可滚', step.scrollTop === 0 && step.titleSeen && step.blank <= 24, step)
  await cdp.shot('narrow-onboarding', shots)
}
