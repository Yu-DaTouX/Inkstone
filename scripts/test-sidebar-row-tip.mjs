import { runSuite } from './lib/test-suite.mjs'
import { parseHTML } from 'linkedom'

await runSuite(import.meta.url, async (ok, compile) => {
  const { createRowTipArbiter, isRowAction } = await compile('src/renderer/src/t3/components/sidebar/row-tip.ts')
  const { window } = parseHTML('<html><body><div id="row" data-sidebar-row="local:a"><span id="title">标题</span><span class="actions"><button id="archive">归档</button><span role="button" id="snooze">休眠</span></span></div><button id="outside">外</button><div role="menu" id="menu" aria-label="休眠"><div role="menuitem" id="item">1 小时</div></div></body></html>')
  const saved = globalThis.Element
  globalThis.Element = window.Element
  const $ = (id) => window.document.getElementById(id)
  const row = $('row')
  ok(isRowAction($('archive'), row) && isRowAction($('snooze'), row), '行内按钮（含 role=button）算行内操作')
  ok(!isRowAction($('title'), row) && !isRowAction(row, row) && !isRowAction($('outside'), row) && !isRowAction(null, row), '标题、行本身、行外和空目标都不算')

  // 模拟提示组件：card 表示悬停卡此刻是否显示（受控 isOpen = rowTip && !blocked）
  const make = () => {
    const pending = new Map()
    const escapes = new Set()
    let next = 0
    let active = null
    const log = { blocked: false, rowTip: false, reopen: 0, close: 0 }
    const arbiter = createRowTipArbiter({
      delay: 450,
      onBlocked: (value) => { log.blocked = value },
      reopen: () => { log.reopen += 1; log.rowTip = true },
      close: () => { log.close += 1; log.rowTip = false },
      timers: {
        set: (fn) => { pending.set(++next, fn); return next },
        clear: (id) => pending.delete(id),
        onEscape: (fn) => { escapes.add(fn); return () => escapes.delete(fn) },
        activeElement: () => active
      }
    })
    const flush = () => { const fns = [...pending.values()]; pending.clear(); fns.forEach((fn) => fn()) }
    const esc = () => [...escapes].forEach((fn) => fn())
    const card = () => log.rowTip && !log.blocked
    // 提示组件自己的悬停打开（指针在正文停够延迟）
    const hoverOpen = () => { log.rowTip = true }
    const focusOn = (el) => { active = el }
    return { arbiter, log, flush, esc, card, hoverOpen, pending, escapes, focusOn }
  }

  {
    const { arbiter, log, flush, card, hoverOpen } = make()
    arbiter.enter(row)
    arbiter.pointer(false)
    hoverOpen()
    ok(card(), '准备：正文悬停，悬停卡显示')
    arbiter.pointer(true)
    ok(!card() && log.blocked, '同一行：移到操作按钮上时藏起悬停卡')
    arbiter.pointer(false)
    ok(!card(), '刚回正文：不立刻弹出，先等悬停延迟')
    flush()
    ok(card() && log.reopen === 1, '回到正文后按悬停延迟补开，不必重新进入行')
    log.rowTip = false
    arbiter.pointer(false)
    flush()
    ok(!card() && log.reopen === 1, 'Esc 关掉后在正文里移动不会被弹回')
    arbiter.leave()
    ok(log.close >= 2 && !log.rowTip, '离开行：关掉补开的悬停卡，不残留')
  }
  {
    const { arbiter, log, flush, card } = make()
    arbiter.enter(row)
    arbiter.pointer(false)
    arbiter.focus(true, row)
    flush()
    ok(log.blocked && !card() && log.reopen === 0, '指针不动、键盘聚焦到行内按钮：藏起悬停卡，不补开')
    arbiter.menu(true)
    arbiter.focus(false, row)
    flush()
    ok(log.blocked && log.reopen === 0, '指针不动、键盘打开休眠菜单（焦点移进菜单离开行）：菜单开着仍算阻塞，不补开')
    arbiter.menu(false)
    arbiter.focus(true, row)
    flush()
    ok(log.blocked && log.reopen === 0, '菜单关闭、焦点回到休眠按钮：仍阻塞')
    arbiter.focus(false, row)
    flush()
    ok(!log.blocked && log.reopen === 1 && card(), '焦点离开按钮、指针一直在正文：补开悬停卡')
  }
  {
    const { arbiter, log, flush } = make()
    arbiter.enter(row)
    arbiter.focus(true, row)
    arbiter.pointer(true)
    arbiter.pointer(false)
    flush()
    ok(log.blocked && log.reopen === 0, '焦点留在按钮上、指针回正文：指针与焦点分开记，仍不补开')
  }
  {
    const { arbiter, log, flush } = make()
    arbiter.enter(row)
    arbiter.pointer(true)
    arbiter.pointer(false)
    arbiter.pointer(true)
    flush()
    ok(log.reopen === 0, '延迟内又移回按钮：不打开')
    arbiter.leave()
    ok(!log.blocked, '离开行：复位指针状态')
    flush()
    ok(log.reopen === 0, '离开行后不补开')
  }
  {
    const { arbiter, log, flush, esc, escapes } = make()
    arbiter.enter(row)
    arbiter.pointer(true)
    arbiter.pointer(false)
    ok(escapes.size === 1, '等待补开期间才监听 Esc')
    esc()
    flush()
    ok(log.reopen === 0 && escapes.size === 0, '等待期间按 Esc：放弃这次补开并退订')
  }
  {
    const { arbiter, log, flush, pending } = make()
    arbiter.enter(row)
    arbiter.pointer(true)
    arbiter.pointer(false)
    arbiter.cancel()
    flush()
    ok(log.reopen === 0 && pending.size === 0, '等待期间开始拖拽：取消补开计时')
  }
  {
    const { arbiter, log, flush, card, hoverOpen } = make()
    arbiter.enter(row)
    hoverOpen()
    arbiter.menu(true)
    ok(!card() && log.close === 1, '菜单打开：关掉已显示的悬停卡')
    arbiter.leave()
    flush()
    ok(log.reopen === 0, '打开休眠菜单后指针移进菜单（离开行）：不弹悬停卡')
  }
  {
    const { arbiter, log, flush, focusOn } = make()
    arbiter.enter(row)
    arbiter.menu(true)
    focusOn($('snooze'))
    arbiter.menu(false)
    flush()
    ok(log.reopen === 0 && log.blocked, '菜单用 Esc 关闭、焦点回到休眠按钮却没有行上的 focus 事件：补开前核对焦点，不弹悬停卡')
    focusOn(null)
    arbiter.focus(false, row)
    flush()
    ok(log.reopen === 1, '焦点真正离开按钮后照常补开')
    arbiter.pointer(true)
    arbiter.menu(true)
    focusOn($('item'))
    arbiter.menu(false)
    arbiter.pointer(false)
    flush()
    ok(log.reopen === 1, '菜单已关但焦点还留在收起中的菜单里：顺延，不补开')
    focusOn(null)
    flush()
    ok(log.reopen === 2, '焦点离开菜单后再补开')
    focusOn($('snooze'))
    ok(arbiter.allowOpen() === false && log.blocked, '焦点从菜单回到按钮时提示组件请求打开：按当前焦点拒绝并转为阻塞')
    focusOn($('title'))
    arbiter.focus(false, row)
    ok(arbiter.allowOpen() === true, '焦点不在按钮上：允许提示组件打开')
  }
  {
    const { arbiter, log, pending } = make()
    arbiter.enter(row)
    arbiter.pointer(true)
    arbiter.pointer(false)
    arbiter.dispose()
    ok(pending.size === 0 && log.reopen === 0, '卸载（如行被移走）时清掉待打开的计时')
  }
  globalThis.Element = saved
})
