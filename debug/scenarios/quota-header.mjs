import { mkdirSync, writeFileSync } from 'node:fs'

export const meta = { quota: true, description: '额度页账号卡片标题：两个 ChatGPT 账号、长套餐名、长任务名，宽窄面板和中英文下文字不重叠、不出界，也不显示所在任务' }

const HOUR = 3600_000
const TITLE = '多中继自动切换 · 批量远程命令执行'

function cards(sessionId) {
  const now = Date.now()
  const win = (id, label, used, durationMs, left, more = {}) => ({ id, label, used, total: 100, durationMs, resetAt: now + left, ...more })
  const windows = (used, more) => [win('primary', '5 小时', used, 5 * HOUR, 0.24 * HOUR, more), win('secondary', '本周', 2, 168 * HOUR, 163 * HOUR)]
  const card = (n, more) => ({ key: `k${n}`, instance: `openai-codex-${n}-${String(n).repeat(24)}`, source: 'yan', provider: 'openai-codex', name: 'ChatGPT', status: 'ok', checkedAt: now, windows: windows(14), sessionIds: [sessionId], ...more })
  return [
    card(1, { email: 'first.account.with.a.long.name@example.com', plan: 'team', active: true, switchable: true }),
    card(2, { email: 'second@example.com', plan: 'self_serve_business_usage_based', switchable: true, windows: windows(38) }),
    card(3, { email: 'third@example.com', plan: 'enterprise_cbp_usage_based', status: 'limited', switchable: true, windows: windows(100, { exceeded: true }) }),
    card(4, { label: '公司给的那个备用账号', plan: 'plus', switchable: true })
  ]
}

/** 每张卡标题行里各段文字的位置：两两不压住，也不伸出标题行 */
const MEASURE = `(() => [...document.querySelectorAll('[data-testid=v3-wb-quota] .wb-quota-group')].flatMap((group) => [...group.querySelectorAll('.wb-quota-card > .wb-quota-id')].map((row) => {
  const box = (el) => { const r = el.getBoundingClientRect(); return { name: (el.textContent.trim() || el.getAttribute('aria-label') || '').slice(0, 30), left: r.left, right: r.right, width: r.width } }
  const parts = [...row.querySelectorAll('.account-mark, .wb-quota-email, .wb-quota-name-main, .wb-quota-name-plan, .wb-quota-recover, .ui-badge, .wb-quota-fold-icon, .wb-quota-switch-slot')].map(box).filter((b) => b.width > 0).sort((a, b) => a.left - b.left)
  const row_ = row.getBoundingClientRect()
  return {
    text: row.innerText.replace(/\\s+/g, ' ').trim(),
    parts: parts.map((b) => [b.name, Math.round(b.width)]),
    bad: [
      ...parts.slice(1).filter((b, i) => b.left < parts[i].right - 0.5).map((b) => '压住：' + b.name),
      ...[...row.querySelectorAll('.wb-quota-email, .wb-quota-name-main')].filter((el) => el.getBoundingClientRect().width < 16).map(() => '账号被挤没'),
      ...parts.filter((b) => b.right > row_.right + 0.5).map((b) => '出界：' + b.name),
      ...[...row.querySelectorAll('.ui-badge, .account-mark')].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => '截断：' + el.textContent)
    ]
  }
})))()`

export default async function run({ cdp, box, runDir, check, waitFor, sleep, newSession, turn, state }) {
  const shots = process.env.YAN_DEBUG_DEMO_SHOTS || runDir
  mkdirSync(shots, { recursive: true })
  await newSession(box.project)
  await turn('SHORTDONE', { settleMs: 300 })
  const sessionId = await state('s.session.sessionId')
  await cdp.evaluate(`window.__yanStore.setState({ manualTitles: { ${JSON.stringify(sessionId)}: ${JSON.stringify(TITLE)} } })`)
  writeFileSync(box.quotaFixture, JSON.stringify(cards(sessionId)))
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await cdp.evaluate(`window.__yanRightPanel.getState().open({ id: 'quota', kind: 'quota' })`)
  await waitFor(`document.querySelectorAll('[data-testid=v3-wb-quota] .wb-quota-card').length >= 4`, 15000)
  for (const lang of ['zh-CN', 'en-US']) {
    await cdp.evaluate(`window.__yanStore.getState().patchSettings({ lang: '${lang}' })`)
    // 360 是右栏能拖到的最窄，280 是分屏里的右栏
    for (const width of [520, 360, 280]) {
      await cdp.evaluate(`(() => { window.__yanRightPanel.getState().setWidth(${Math.max(width, 360)}); document.querySelector('[data-testid=v3-wb-quota]').style.width = ${width < 360 ? `'${width}px'` : `''`} })()`)
      await sleep(500)
      const rows = await cdp.evaluate(MEASURE)
      const where = `${lang} ${width}px`
      check(`${where}：标题里的文字不重叠、不出界`, rows.length === 4 && rows.every((row) => !row.bad.length), rows)
      check(`${where}：不显示所在任务`, rows.every((row) => !row.text.includes('多中继')), rows.map((row) => row.text))
      await cdp.shot(`quota-header-${lang}-${width}`, shots)
      // 鼠标停在能切换的卡上，右边会多出「切换」；再点开第一张卡的邮箱
      const at = await cdp.evaluate(`(() => { const r = document.querySelectorAll('[data-testid=v3-wb-quota] .wb-quota-card')[1].getBoundingClientRect(); document.querySelector('[data-testid=v3-wb-quota] .wb-quota-email').click(); return { x: r.left + 20, y: r.top + 20 } })()`)
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at })
      await sleep(400)
      const hovered = await cdp.evaluate(MEASURE)
      check(`${where}：显示邮箱、露出切换按钮时也不重叠`, hovered.every((row) => !row.bad.length), hovered)
      await cdp.shot(`quota-header-${lang}-${width}-hover`, shots)
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 })
      await cdp.evaluate(`document.querySelector('[data-testid=v3-wb-quota] .wb-quota-email').click()`)
    }
  }
}
