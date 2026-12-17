import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { createLinkClickGate, LINK_DOUBLE_CLICK_MS } = await compile('src/renderer/src/features/session/link-clicks.ts', { platform: 'neutral' })

  const fakeTimers = () => {
    let now = 0
    let nextId = 1
    const queue = new Map()
    return {
      set: (run, ms) => { const id = nextId++; queue.set(id, { at: now + ms, run }); return id },
      clear: (id) => { queue.delete(id) },
      advance(ms) {
        now += ms
        for (const [id, task] of [...queue]) if (task.at <= now) { queue.delete(id); task.run() }
      },
      pending: () => queue.size
    }
  }
  const setup = () => {
    const timers = fakeTimers()
    const gate = createLinkClickGate(timers)
    const log = []
    const click = (detail, immediate) => gate.click(detail, () => log.push('builtin'), immediate)
    const dbl = () => gate.doubleClick(() => log.push('external'))
    return { timers, gate, log, click, dbl }
  }

  {
    const { timers, log, click } = setup()
    click(1)
    ok(log.length === 0, '单击不会立刻打开')
    timers.advance(LINK_DOUBLE_CLICK_MS)
    ok(log.join() === 'builtin', '过了双击窗口才在内置浏览器打开')
  }
  {
    const { timers, log, click, dbl } = setup()
    click(1)
    timers.advance(120)
    click(2)
    dbl()
    timers.advance(1000)
    ok(log.join() === 'external', '双击只在系统浏览器打开，不会先开内置浏览器', log.join())
    ok(timers.pending() === 0, '双击后没有遗留的待执行单击')
  }
  {
    const { log, click } = setup()
    click(0)
    ok(log.join() === 'builtin', '键盘触发（detail=0）立刻打开')
  }
  {
    const { timers, log, click, dbl } = setup()
    click(1, true)
    ok(log.join() === 'builtin', '设置为系统浏览器时单击立刻打开')
    click(2, true)
    timers.advance(1000)
    ok(log.join() === 'builtin', '第二下单击不会再开一次')
    dbl()
    ok(log.join() === 'builtin,external', '双击动作由调用方决定是否再开')
  }
  {
    const { timers, log, gate } = setup()
    gate.click(1, () => log.push('a'))
    timers.advance(100)
    gate.click(1, () => log.push('b'))
    timers.advance(LINK_DOUBLE_CLICK_MS)
    ok(log.join() === 'b', '快速点另一个链接时只打开后点的那个', log.join())
  }
  {
    const { timers, log, click, dbl } = setup()
    click(1)
    timers.advance(100)
    click(2)
    dbl()
    click(3)
    timers.advance(1000)
    ok(log.join() === 'external', '三连击也只开一次系统浏览器')
  }
})
