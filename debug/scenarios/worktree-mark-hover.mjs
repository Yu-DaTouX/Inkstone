import { existsSync } from 'node:fs'

export const meta = { description: '侧栏工作树标记：分支图标、悬停不再弹工作树提示、读屏仍能听到路径与分支；不调用真实模型' }

export default async function run({ cdp, box, check, report, waitFor, sleep, shot }) {
  const ev = (expr) => cdp.evaluate(expr)
  await waitFor('s.conn === "ready"')
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false })
  await ev(`window.__yanStore.getState().patchSettings({ theme: 'dark', lang: 'zh-CN' })`)
  await ev(`window.__yanStore.getState().newSession({ cwd: ${JSON.stringify(box.project)} })`)
  await sleep(1200)
  const armed = await ev(`(() => { const toggle = document.querySelector('[data-testid="composer-worktree"]'); if (!toggle) return null; toggle.click(); return true })()`)
  check('输入框下方有工作树开关', armed === true)
  await sleep(400)
  check('开关记下工作树意向', await ev(`document.querySelector('[data-testid="composer-worktree"]')?.hasAttribute('data-selected') === true`))
  await ev(`window.__yanStore.getState().insertIntoComposer('WRITES 在工作树里写点东西')`)
  await sleep(400)
  await ev(`document.querySelector('.t3-send')?.click()`)
  await waitFor(`(() => { const s = window.__yanStore.getState(); const runner = s.runners.find((item) => (item.runId ?? item.id) === s.activeRunnerId); return /Inkstone-\\d{8}-\\d+/.test(s.session?.cwd ?? runner?.cwd ?? '') && runner?.isolationBranch })()`, 90000, 200)
  await waitFor(`!(s.session?.isStreaming || s.session?.isAgentRunning)`, 90000, 100)
  await ev(`window.__yanStore.getState().refreshSessions()`)
  await sleep(1200)

  const opened = await ev(`(() => {
    const header = document.querySelector('[data-sidebar-row^="folder:"]')
    if (!header) return null
    const button = header.querySelector('button') ?? header
    button.click()
    return header.getAttribute('data-sidebar-row')
  })()`)
  await sleep(1200)
  report.opened = opened
  report.list = await ev(`(async () => {
    const items = await window.yan.listSessions()
    const s = window.__yanStore.getState()
    const mine = items.find((item) => item.id === s.session?.sessionId || item.path === s.session?.sessionFile)
    return { count: items.length, branch: mine?.worktreeBranch ?? null, cwd: mine?.cwd ?? null, rows: document.querySelectorAll('[data-sidebar-row]').length, threadRows: document.querySelectorAll('.t3-thread-row').length }
  })()`)
  const mark = await ev(`(() => {
    const node = document.querySelector('.t3-worktree-mark')
    if (!node) return null
    const icon = node.querySelector('svg')
    return {
      marks: document.querySelectorAll('.t3-worktree-mark').length,
      icon: icon?.getAttribute('data-icon') ?? null,
      ariaLabel: node.getAttribute('aria-label') ?? null,
      tabbable: node.getAttribute('tabindex') ?? null,
      box: (() => { const r = node.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)] })()
    }
  })()`)
  report.mark = mark
  check('侧栏行出现工作树标记', !!mark && mark.marks >= 1, mark)
  check('标记用分支图标', mark?.icon === 'GitBranch', mark?.icon)
  check('标记仍带读屏说明（含路径与分支）', /工作树/.test(mark?.ariaLabel ?? '') && /Inkstone\//.test(mark?.ariaLabel ?? ''), mark?.ariaLabel)
  check('标记不进入键盘顺序', mark?.tabbable === null, mark?.tabbable)

  if (mark) {
    const box2 = await ev(`(() => { const r = document.querySelector('.t3-worktree-mark').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()`)
    await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box2.x, y: box2.y, button: 'none' })
    await sleep(2000)
    const tip = await ev(`(() => { const tips = [...document.querySelectorAll('[role="tooltip"]')].filter((node) => node.offsetParent !== null); return tips.map((node) => node.textContent?.trim()) })()`)
    report.tooltips = tip
    check('悬停 2 秒不再弹工作树提示', tip.every((text) => !/工作树|Worktree/.test(text ?? '')), tip)
    await shot('worktree-mark-hover')
  }
  check('会话确实开在工作树目录里', existsSync(`${box.project}-worktrees`), `${box.project}-worktrees`)
}
