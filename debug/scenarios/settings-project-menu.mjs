import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { evidenceDir } from '../lib/env.mjs'
import { click, MOD, press, typeText } from '../lib/review-kit.mjs'

export const meta = { description: '窄窗设置搜索与项目右键分组、归档恢复' }

export default async function run({ cdp, box, fake, waitFor, check, sleep, log }) {
  const evidence = evidenceDir('2026-12-01-settings-project-menu')
  mkdirSync(evidence, { recursive: true })
  log('截图：', evidence)
  const ev = cdp.evaluate
  const q = (selector) => `document.querySelector(${JSON.stringify(selector)})`
  const testId = (id) => `[data-testid="${id}"]`
  const settings = testId('settings-root')
  const search = `${testId('settings-search')} input`
  const tabs = `${settings} .ui-settings-tabs`
  const hits = '.ui-settings-search__results'
  const advanced = testId('v3-session-advanced')
  const hitIds = () => ev(`[...${q(hits)}.querySelectorAll('[data-testid]')].map(el => el.dataset.testid)`)
  const viewport = (width, height) => cdp.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  const shot = (name) => cdp.shot(name, evidence)
  const find = () => press(cdp, 'f', { modifiers: MOD.ctrl })
  const escape = () => press(cdp, 'Escape')
  const searchFocused = () => ev(`document.activeElement === ${q(search)}`)
  const query = async (text) => {
    await typeText(cdp, text)
    await waitFor(`!!${q(hits + ' [role="option"]')}`)
  }
  const expectReveal = async (id, label) => {
    const row = `[data-setting-id="${id}"]`
    await waitFor(`${q(advanced)}?.getAttribute('aria-expanded') === 'true'`)
    await waitFor(`!!${q(`${row}[data-flash]`)}`)
    check(label, true, id)
  }

  const second = join(box.runDir, 'review-project')
  mkdirSync(second, { recursive: true })
  await waitFor('s.conn === "ready" && !!s.settings')
  await ev(`window.__yanStore.getState().patchSettings(${JSON.stringify({
    lang: 'zh-CN', theme: 'dark', recentCwds: [box.project, second]
  })})`)
  await ev('window.__yanStore.getState().setUiScale(1)')
  await viewport(768, 600)
  await ev('window.__yanStore.getState().openSettings()')
  await waitFor(`${q(settings)}?.dataset.layout === 'split'`)
  await find()
  check('768 宽设置仍可用 Ctrl+F', await searchFocused())
  await query('重试')
  const wideHits = await hitIds()
  const activeHit = await ev(`document.getElementById(${q(search)}.getAttribute('aria-activedescendant'))?.dataset.testid`)
  const targetId = activeHit.replace('settings-hit-', '')
  await press(cdp, 'Enter')
  await expectReveal(targetId, '宽窗键盘命中并展开高级项')
  await click(cdp, advanced, { waitMs: 250 })
  await waitFor(`${q(advanced)}?.getAttribute('aria-expanded') === 'false'`)

  await viewport(640, 600)
  await waitFor(`${q(settings)}?.dataset.layout === 'stacked'`)
  check('640 宽只显示一个搜索框及分类条', await ev(`document.querySelectorAll(${JSON.stringify(search)}).length === 1 && !!${q(tabs)}`))
  await find()
  check('窄窗 Ctrl+F 聚焦搜索', await searchFocused())
  await press(cdp, '/')
  check('在输入框内 / 仍是普通字符', await ev(`${q(search)}?.value === '/'`))
  await escape()
  check('Esc 先清空搜索并保留设置', await ev(`!!${q(settings)} && !${q(hits)} && ${q(search)}.value === ''`))
  await ev(`${q(`${tabs} [aria-selected="true"]`)}.focus()`)
  await ev(`${q(tabs)}.contains(document.activeElement) && document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key:'f', ctrlKey:true, isComposing:true, bubbles:true }))`)
  check('组合输入时 Ctrl+F 不抢焦点', await ev(`${q(tabs)}.contains(document.activeElement)`))
  await press(cdp, '/')
  check('窄窗 / 聚焦搜索且不输入字符', await ev(`document.activeElement === ${q(search)} && ${q(search)}.value === ''`))
  await query('重试')
  check('宽窄窗返回相同的搜索项和顺序', JSON.stringify(await hitIds()) === JSON.stringify(wideHits), wideHits)
  const bounds = await ev(`(() => { const p=${q(hits)}.getBoundingClientRect(), m=${q('.ui-settings-modal')}.getBoundingClientRect(); return p.left >= m.left && p.right <= m.right && p.bottom <= m.bottom })()`)
  check('窄窗搜索结果完整落在设置框内', bounds)
  await shot('01-narrow-search-dark')
  await click(cdp, testId(activeHit), { waitMs: 200 })
  await expectReveal(targetId, '窄窗鼠标选择同一项后展开并高亮')
  await shot('02-narrow-reveal-dark')
  await ev(`window.__yanStore.getState().patchSettings({theme:'light'})`)
  await click(cdp, search, { waitMs: 200 })
  check('窄窗鼠标可直接聚焦搜索', await searchFocused())
  await query('重试')
  await shot('03-narrow-search-light')
  await escape()
  await escape()
  await waitFor(`!${q(settings)}`)
  check('搜索退出后再次 Esc 可关闭设置', true)

  await viewport(1200, 850)
  const projectId = await ev(`window.__yanStore.getState().settings.projects.find(p => p.cwd === ${JSON.stringify(second)}).id`)
  const row = `[data-sidebar-row="folder:${projectId}"]`
  const menu = testId('v3-project-menu')
  const item = (key) => `${menu} [data-key="${key}"]`
  const menuItems = () => ev(`[...${q(menu)}.querySelectorAll('[data-key], .ui-menu__separator')].map(el => el.dataset.key ?? '|')`)
  const dangerous = () => ev(`[...${q(menu)}.querySelectorAll('[data-tone="danger"]')].map(el => el.dataset.key)`)
  await click(cdp, row, { button: 'right' })
  await waitFor(`!!${q(menu)}`)
  const active = await menuItems()
  check('活动项目菜单对齐 T3：新建 / 复制路径 / 置顶 / 项目设置，无标红项', active.filter(key => key !== 'new-worktree').join() === 'new,|,copy,pin,settings' && !(await dangerous()).length, active)
  await shot('04-project-menu-light')
  await ev(`${q(item('new'))}.focus()`)
  await press(cdp, 'ArrowDown')
  const afterNew = await ev('document.activeElement?.dataset.key')
  check('键盘越过分隔线到下一组', afterNew === 'copy' || afterNew === 'new-worktree', afterNew)
  await click(cdp, item('settings'))
  const page = testId('v3-projects-settings')
  await waitFor(`!!${q(page)}`)
  check('「项目设置」打开设置 → 项目页并选中该项目', await ev(`${q(testId('v3-projects-picker'))}.textContent.length > 0 && !!${q(testId('v3-projects-name'))}`))
  await shot('04b-project-settings-light')
  await click(cdp, testId('v3-projects-remove'))
  await waitFor(`!!${q(testId('v3-project-delete'))}`)
  await escape()
  await waitFor(`!${q(testId('v3-project-delete'))}`)
  check('删除项目仍先打开确认框，Esc 取消', true)
  const archived = `s.settings.projects.find(p => p.id === ${JSON.stringify(projectId)})?.archived`
  await click(cdp, testId('v3-projects-archive'))
  await waitFor(`${archived} === true && !${q(row)}`)
  check('设置页归档后项目退出侧栏', true)
  await ev(`window.__yanStore.getState().closeSettings()`)
  await waitFor(`!${q(page)}`)
  await ev(`window.__yanStore.getState().patchSettings({theme:'dark'})`)
  await click(cdp, testId('v3-project-filter'))
  const archiveToggle = testId('v3-project-filter-archived')
  await waitFor(`!!${q(archiveToggle)}`)
  await ev(`${q(archiveToggle)}.click()`)
  const archivedMore = `.nsp__option--muted ${testId('v3-project-filter-more')}`
  await waitFor(`!!${q(archivedMore)}`)
  await shot('05-folder-manager-archived-dark')
  await ev(`${q(archivedMore)}.click()`)
  await waitFor(`!!${q(page)}`)
  check('已归档项目的齿轮打开项目设置，按钮为取消归档', await ev(`${q(testId('v3-projects-archive'))}.textContent.includes('取消归档')`))
  await click(cdp, testId('v3-projects-archive'))
  await waitFor(`${archived} === false && !!${q(row)}`)
  check('项目可恢复并回到原列表', true)
  await ev(`window.__yanStore.getState().closeSettings()`)
  check('没有调用模型', !fake.requests.length)
}
