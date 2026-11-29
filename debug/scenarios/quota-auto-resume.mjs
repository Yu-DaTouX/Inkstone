import { writeFile } from 'node:fs/promises'

export const meta = { description: '额度用完的自动续跑：默认关闭，卡片按钮手动开启；设置开关打开后自动等待；余额不足不触发（需 --quota）' }

export default async function run({ cdp, box, newSession, turn, check, waitFor, sleep, shot }) {
  const ev = (expr) => cdp.evaluate(expr)
  if (!box.quotaFixture) throw new Error('这个场景需要额度夹具：npm run debug -- scenario quota-auto-resume --quota')
  const lastCard = `[...document.querySelectorAll('[data-testid="v3-error-card"]')].at(-1)`
  const bar = `document.querySelector('[data-testid="quota-resume-bar"]')`
  await newSession(box.project)
  await ev(`window.__yanStore.getState().patchSettings({ lang: 'zh-CN', theme: 'dark' })`)
  await writeFile(box.quotaFixture, JSON.stringify([{
    key: 'debug:fake', source: 'yan', provider: 'fake', name: 'Fake', email: 'demo@example.com', plan: 'max', active: true, status: 'ok', checkedAt: Date.now(),
    windows: [{ id: 'weekly', label: '本周', used: 100, total: 100, durationMs: 7 * 24 * 3600_000, resetAt: Date.now() + 2 * 3600_000 }]
  }]))

  check('自动续跑默认关闭', (await ev(`window.__yanStore.getState().settings?.quotaAutoResume`)) === undefined)
  await turn('FAILUSAGE 额度测试')
  await waitFor(`(${lastCard})?.dataset.kind === 'quota'`)
  const button = await ev(`(() => {
    const button = (${lastCard})?.querySelector('[data-testid="v3-error-auto-resume"]')
    const card = (${lastCard})?.getBoundingClientRect()
    const rect = button?.getBoundingClientRect()
    return button && card && rect ? { label: button.textContent, left: rect.left, center: card.left + card.width / 2 } : null
  })()`)
  check('额度用完卡片左下角有自动续跑按钮', !!button && button.left < button.center, button)
  await shot('quota-auto-resume-button')
  await ev(`(${lastCard})?.querySelector('[data-testid="v3-error-auto-resume"]')?.click()`)
  await waitFor(`!!s.quotaResume && !!${bar}`)
  check('点击后进入等待，显示自动续跑卡片', true)
  await shot('quota-auto-resume')
  await ev(`document.querySelector('[data-testid="quota-resume-cancel"]')?.click()`)
  await waitFor(`!s.quotaResume && !${bar}`)
  check('取消后回到原来的错误卡按钮', await ev(`!!(${lastCard})?.querySelector('[data-testid="v3-error-auto-resume"]')`))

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
    const input = node?.querySelector('input') ?? node
    const row = node?.closest('[data-setting-id]')
    const rect = row?.getBoundingClientRect()
    return node ? { checked: input?.checked, visible: !!rect && rect.height > 0 } : null
  })()`)
  check('设置页有默认关闭的自动续跑开关', switchState?.visible === true && switchState.checked === false, switchState)
  await shot('quota-auto-resume-setting')
  await ev(`document.querySelector('[data-testid="v3-session-quota-auto-resume"] input')?.click()`)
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

  await turn('FAILQUOTA 余额不足')
  await sleep(800)
  const balance = await ev(`(() => {
    const card = ${lastCard}
    return { kind: card?.dataset.kind, text: card?.textContent ?? '', button: !!card?.querySelector('[data-testid="v3-error-auto-resume"]'), bar: !!${bar} }
  })()`)
  check('余额不足不自动等待也不显示按钮', balance.kind === 'quota' && balance.text.includes('余额') && !balance.button && !balance.bar, balance)
}
