import { spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const meta = { description: '工作树行：分支图标、没有悬浮提示、点开仍是原来的菜单；对比同区其他行仍带提示' }

export default async function run({ cdp, check, waitFor, report, sleep, shot, newSession, turn }) {
  const ev = (expr) => cdp.evaluate(expr)
  const root = mkdtempSync(join(tmpdir(), 'inkstone-rail-worktree-'))
  const git = (args, cwd = root) => spawnSync('git', ['-c', 'user.name=rail', '-c', 'user.email=rail@example.invalid', ...args], { cwd, encoding: 'utf8' })
  git(['init', '-b', 'main'])
  git(['commit', '-m', 'fixture', '--allow-empty'])
  const linked = `${root}-linked`
  const added = git(['worktree', 'add', '-q', '-b', 'feat/rail-row', linked])
  report.worktreeAdd = added.status
  await newSession(linked)
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1500, height: 940, deviceScaleFactor: 1, mobile: false })
  await sleep(400)
  await turn('你好')
  await waitFor(`!!document.querySelector('[data-testid="wb-rail-environment"]')`, 25000, 100)
  await ev(`document.querySelector('[data-testid="wb-rail-environment"] .wb-tile-toggle')?.click()`)
  await waitFor(`!!document.querySelector('[data-testid="wb-rail-worktree"]')`, 25000, 100)
  await sleep(600)

  const row = '[data-testid="wb-rail-worktree"]'
  const state = await ev(`(() => {
    const button = document.querySelector('${row}')
    const item = button?.closest('li')
    const label = item?.querySelector('.ui-rail-row__label')
    const icon = item?.querySelector('.ui-rail-row__lead svg')
    const branch = document.querySelector('[data-testid="wb-rail-branch"]')
    return {
      buttonTitle: button?.getAttribute('title') ?? null,
      itemTitle: item?.getAttribute('title') ?? null,
      labelTitle: label?.getAttribute('title') ?? null,
      iconClass: icon?.getAttribute('class') ?? null,
      iconName: icon?.getAttribute('data-icon') ?? null,
      iconLabel: icon?.getAttribute('aria-label') ?? null,
      text: item?.innerText?.trim() ?? null,
      branchTitle: branch?.closest('li')?.getAttribute('title') ?? null
    }
  })()`)
  report.row = state
  check('工作树行仍然出现', !!state.text, state.text)
  check('图标换成分支图标', state.iconName === 'GitBranch', state.iconName)
  check('行本身不带悬浮提示', state.itemTitle === null && !state.buttonTitle, state)
  check('标签也不带悬浮提示', state.labelTitle === null, state.labelTitle)
  check('同区其他行仍保留提示', typeof state.branchTitle === 'string' && state.branchTitle.length > 0, state.branchTitle)
  await shot('worktree-row')

  const box = await ev(`(() => { const r = document.querySelector('${row}')?.getBoundingClientRect(); return r ? { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } : null })()`)
  if (box) {
    await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y, button: 'none' })
    await sleep(1500)
    const afterHover = await ev(`document.querySelector('${row}')?.closest('li')?.getAttribute('title') ?? null`)
    check('悬停后也不会出现原生提示', afterHover === null, afterHover)
    await shot('worktree-row-hover')
    await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 })
    await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 })
    await sleep(600)
    const menu = await ev(`(() => { const node = document.querySelector('[role="menu"]'); return node ? { items: [...node.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent?.trim()) } : null })()`)
    report.menu = menu
    check('点开仍是原来的行菜单', !!menu && menu.items.length === 3, menu)
    await shot('worktree-row-menu')
  }
}
