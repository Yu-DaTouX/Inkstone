import { writeFile } from 'node:fs/promises'

export const meta = { description: '额度用完的自动续跑：默认关闭，卡片按钮手动开启；设置开关打开后自动等待；余额不足不触发（需 --quota）' }

export default async function run({ cdp, box, newSession, turn, check, waitFor, sleep, shot }) {
  const ev = (expr) => cdp.evaluate(expr)
  if (!box.quotaFixture) throw new Error('这个场景需要额度夹具：npm run debug -- scenario quota-auto-resume --quota')
  const lastCard = `[...document.querySelectorAll('[data-testid="v3-error-card"]')].at(-1)`
  const bar = `document.querySelector('[data-testid="quota-resume-bar"]')`
  await newSession(box.project)
  await ev(`window.__yanStore.getState().patchSettings({ lang: 'zh-CN', theme: 'light' })`)
  await writeFile(box.quotaFixture, JSON.stringify([{
    key: 'debug:fake', source: 'yan', provider: 'fake', name: 'Fake', email: 'demo@example.com', plan: 'max', active: true, status: 'ok', checkedAt: Date.now(),
    windows: [{ id: 'weekly', label: '本周', used: 100, total: 100, durationMs: 7 * 24 * 3600_000, resetAt: Date.now() + 2 * 3600_000 }]
  }]))

  check('自动续跑默认关闭', (await ev(`window.__yanStore.getState().settings?.quotaAutoResume`)) === undefined)
  await turn('FAILUSAGE 额度测试')
  await waitFor(`(${lastCard})?.dataset.kind === 'quota'`)
  const buttons = await ev(`(() => {
    const card = ${lastCard}
    return { wait: card?.querySelectorAll('[data-testid="v3-error-wait"]').length, label: card?.querySelector('[data-testid="v3-error-wait"]')?.textContent }
  })()`)
  check('额度用完卡片只有一个自动续跑按钮', buttons.wait === 1, buttons)
  await shot('quota-auto-resume-button')
  const cardsBefore = await ev(`document.querySelectorAll('[data-testid="v3-error-card"]').length`)
  await ev(`(${lastCard})?.querySelector('[data-testid="v3-error-wait"]')?.click()`)
  await waitFor(`!!s.quotaResume && !!${bar}`)
  check('点击后同一张卡原地进入等待（不另起一张）', await ev(`document.querySelectorAll('[data-testid="v3-error-card"]').length === ${cardsBefore} - 1 && document.querySelectorAll('[data-testid="quota-resume-bar"]').length === 1`))
  await shot('quota-auto-resume')
  await ev(`document.querySelector('[data-testid="quota-resume-cancel"]')?.click()`)
  await waitFor(`!s.quotaResume && !${bar}`)
  check('取消后回到原来的错误卡按钮', await ev(`!!(${lastCard})?.querySelector('[data-testid="v3-error-wait"]')`))

  await ev(`window.__yanStore.getState().openSettings()`)
  await sleep(900)
  await ev(`(() => { const input = document.querySelector('[data-testid="settings-search"] input, input[data-testid="settings-search"]'); if (!input) return; input.focus() })()`)
  await cdp.call('Input.insertText', { text: '额度用完' })
  await sleep(600)
  const hit = await ev(`(() => { const n = document.querySelector('[data-testid="settings-hit-session-quota-auto-resume"]'); if (!n) return null; n.click(); return n.textContent })()`)
  check('设置页搜索能命中额度自动续跑', !!hit, hit)
  await sleep(1200)
  const switchState = await ev(`(() => {
    const node = document.querySelector('[data-testid="v3-session-quota-auto-resume"]')
    const toggle = node?.querySelector('[role="switch"]')
    const row = node?.closest('[data-setting-id]')
    const rect = row?.getBoundingClientRect()
    return node ? { checked: toggle?.getAttribute('aria-checked') === 'true', visible: !!rect && rect.height > 0 } : null
  })()`)
  check('设置页有默认关闭的自动续跑开关', switchState?.visible === true && switchState.checked === false, switchState)
  await shot('quota-auto-resume-setting')
  await ev(`document.querySelector('[data-testid="v3-session-quota-auto-resume"] [role="switch"]')?.click()`)
  await waitFor(`window.__yanStore.getState().settings?.quotaAutoResume === true`)
  check('打开开关后写入设置', true)
  await ev(`window.__yanStore.getState().closeSettings()`)
  await sleep(500)

  await turn('FAILUSAGE 自动等待测试')
  await waitFor(`!!${bar}`)
  check('开关打开后无需点击自动进入等待', await ev(`!!window.__yanStore.getState().quotaResume && !!${bar}`))
  await shot('quota-auto-resume-auto')
  await ev(`document.querySelector('[data-testid="quota-resume-cancel"]')?.click()`)
  await waitFor(`!s.quotaResume && !${bar}`)
  await sleep(600)
  check('取消后不会立即重新自动等待', await ev(`!window.__yanStore.getState().quotaResume && !${bar}`))
  check('取消后错误卡恢复手动按钮', await ev(`!!(${lastCard})?.querySelector('[data-testid="v3-error-wait"]')`))

  await turn('FAILQUOTA 余额不足')
  await sleep(800)
  const balance = await ev(`(() => {
    const card = ${lastCard}
    return { kind: card?.dataset.kind, text: card?.textContent ?? '', button: !!card?.querySelector('[data-testid="v3-error-wait"]'), bar: !!${bar} }
  })()`)
  check('余额不足不自动等待也不显示按钮', balance.kind === 'quota' && balance.text.includes('余额') && !balance.button && !balance.bar, balance)
}
