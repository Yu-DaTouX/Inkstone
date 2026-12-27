import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { activateTerminal, onActivateTerminal } = await compile('src/renderer/src/features/terminal/terminal-activate.ts')
  const selected = []
  const listen = (owner, tabs) => onActivateTerminal((key, id) => {
    if (owner !== key || !tabs.includes(id)) return false
    selected.push(id)
    return true
  })
  activateTerminal('a', 'first')
  const b = listen('b', ['first'])
  ok(!selected.length, '其他项目不能消费挂载前的激活请求')
  listen('a', ['first', 'last'])()
  ok(selected.join() === 'first', '挂载前指定首项不能丢失')
  const loading = listen('a', [])
  activateTerminal('a', 'last')
  activateTerminal('a', 'first')
  loading()
  listen('a', ['first', 'last'])()
  listen('a', ['first', 'last'])()
  ok(selected.join() === 'first,first', '加载期间只消费最后一次意图，重挂不重复激活')
  b()
})
