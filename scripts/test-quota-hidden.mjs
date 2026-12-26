import { runSuite } from './lib/test-suite.mjs'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  const pane = await readFile('src/renderer/src/features/workbench/QuotaPane.tsx', 'utf8')
  const { hidden } = await compileInline(`
    export async function hidden(credit) {
      let finish, busy = null, loads = 0
      const action = () => new Promise(resolve => { finish = resolve })
      const window = { yan: { codexAccountSwitch: action, accountResetCredit: action } }
      const alive = { current: true }, setBusyKey = value => { busy = value }, setNotice = () => {}, load = () => loads++
      const card = { provider: 'openai-codex', key: 'fixture' }
      ${pane.slice(pane.indexOf('  const switchTo = async'), pane.indexOf('  const cards = orderAccountCardsForProvider'))}
      const pending = credit ? redeem(card, 'fixture') : switchTo(card)
      alive.current = false
      const during = busy
      finish({ ok: true })
      await pending
      alive.current = true
      return { during, busy, loads }
    }
  `)
  for (const credit of [false, true]) {
    assert.deepEqual(await hidden(credit), { during: 'fixture', busy: null, loads: 0 })
    ok(true, '隐藏时操作仍防重复，完成后解锁且不触发后台加载')
  }
})
