;(async () => {
  const out = []
  const probe = window.__yanProbe
  const { wait, byTestId: q } = probe
  const check = probe.checkLines(out, true)
  const until = (predicate, timeout = 4000) => probe.until(predicate, timeout)
  const store = window.__yanStore
  const hover = (el) => {
    for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter']) {
      el.dispatchEvent(new PointerEvent(type, { pointerType: 'mouse', bubbles: type.endsWith('over'), clientX: 40, clientY: 40 }))
    }
  }
  try {
    const now = Date.now()
    const cwd = 'C:\\probe\\sidebar-archive'
    const make = (i, archived) => ({
      id: `probe-arch-${archived ? 'a' : 'l'}${i}`,
      path: `${cwd}\\probe-arch-${archived ? 'a' : 'l'}${i}.jsonl`,
      cwd,
      title: `${archived ? '归档会话' : '活跃会话'} ${i}`,
      named: true,
      createdAt: now - (i + 2) * 3_600_000,
      updatedAt: now - i * 600_000,
      lastActivityAt: now - i * 600_000,
      messageCount: 10 + i,
      model: 'probe',
      ...(archived ? { archivedAt: now - i * 60_000 } : {})
    })
    const sessions = [...Array.from({ length: 24 }, (_, i) => make(i, false)), ...Array.from({ length: 37 }, (_, i) => make(i, true))]
    store.setState({ sessions })

    const archiveBar = () => q('t3-sidebar-archive-bar')
    const openArchive = async () => { archiveBar()?.click() }
    check(await until(() => !!q('t3-sidebar-utility-settings')), '底栏就绪')
    check(!q('t3-sidebar-utility-archived'), '底栏不再有归档图标')
    check(!q('sidebar-settled-header'), '会话列表里不再有「已归档」分区')
    check(!!archiveBar(), '归档入口是页脚上方的细长条')
    if (archiveBar()) {
      const r = archiveBar().getBoundingClientRect()
      const menu = document.querySelector('.t3-sidebar-footer__menu')?.getBoundingClientRect()
      check(r.height <= 24 && r.width > r.height * 4, '细长条：矮而横贯整栏', JSON.stringify({ w: Math.round(r.width), h: Math.round(r.height) }))
      check(!!menu && r.bottom <= menu.top + 1, '细长条位于底栏图标行上方', JSON.stringify({ bar: Math.round(r.bottom), menu: Math.round(menu?.top ?? -1) }))
      check(archiveBar().getAttribute('aria-label')?.includes('37') === true, '细长条名称带数量', archiveBar().getAttribute('aria-label'))
    }
    check(!!q('t3-sidebar-utility-settings'), '设置图标仍在底栏')

    out.push('--- 悬浮卡片 ---')
    const row = document.querySelector('[data-sidebar-row] .t3-thread-row, [data-sidebar-row]')
    if (row) hover(row)
    const card = await until(() => !!document.querySelector('.t3-hover-card'), 3000) ? document.querySelector('.t3-hover-card') : null
    if (card) {
      check(!card.querySelector('.t3-thread-row__hover-excerpt'), '卡片不显示回复摘要')
      check(/条消息/.test(card.textContent ?? '') && /创建/.test(card.textContent ?? ''), '卡片显示消息数与时间', card.querySelector('.t3-thread-row__hover-facts')?.textContent)
      check(card.textContent?.includes(cwd) === true, '卡片显示工作目录')
      await wait(3500)
    } else {
      out.push('  · 合成指针事件未能触发悬浮卡片（react-aria 悬浮需真实指针），此项不计入结论')
    }
    document.body.dispatchEvent(new PointerEvent('pointerover', { pointerType: 'mouse', bubbles: true }))

    out.push('--- 归档面板 ---')
    await openArchive()
    check(await until(() => !!q('t3-sidebar-archive')), '点击后升起归档面板')
    await wait(400)
    const panel = q('t3-sidebar-archive')
    const menu = document.querySelector('.t3-sidebar-footer__menu')
    check(!!menu && panel.getBoundingClientRect().bottom <= menu.getBoundingClientRect().top + 1, '面板固定在底栏上方', JSON.stringify({ panel: Math.round(panel.getBoundingClientRect().bottom), menu: Math.round(menu?.getBoundingClientRect().top ?? -1) }))
    check(panel.querySelectorAll('[data-sidebar-row]').length >= 10, '面板内渲染归档会话', String(panel.querySelectorAll('[data-sidebar-row]').length))
    if (archiveBar()) check(archiveBar().getAttribute('aria-expanded') === 'true', '细长条展开时 aria-expanded 为 true')

    q('t3-sidebar-archive-more')?.click()
    check(await until(() => panel.querySelectorAll('[data-sidebar-row]').length > 10), '「显示更多」在面板内追加', String(panel.querySelectorAll('[data-sidebar-row]').length))
    const list = panel.querySelector('.t3-sidebar-archive__list')
    list.scrollTop = 120
    await wait(400)
    const fade = getComputedStyle(list).getPropertyValue('--t3-sidebar-fade').trim()
    check(list.scrollTop > 0 && fade !== '' && fade !== '0px', '归档列表滚离顶部后渐隐遮罩展开', JSON.stringify({ top: list.scrollTop, fade }))
    const scroll = document.querySelector('.t3-sidebar-shell__scroll')
    out.push(`  · 会话列表 scrollHeight=${scroll?.scrollHeight} clientHeight=${scroll?.clientHeight}`)
    if (scroll && scroll.scrollHeight > scroll.clientHeight) {
      scroll.scrollTop = 80
      await wait(400)
      const f2 = getComputedStyle(scroll).getPropertyValue('--t3-sidebar-fade').trim()
      check(f2 !== '' && f2 !== '0px', '会话列表滚离顶部后渐隐遮罩展开', JSON.stringify({ top: scroll.scrollTop, fade: f2 }))
      scroll.scrollTop = 0
      await wait(400)
      const f3 = getComputedStyle(scroll).getPropertyValue('--t3-sidebar-fade').trim()
      check(f3 === '0px', '回到顶部遮罩收起', f3)
      scroll.scrollTop = 80
    }

    panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    check(await until(() => !q('t3-sidebar-archive')), 'Esc 收起面板')
    await openArchive()
    check(await until(() => !!q('t3-sidebar-archive')), '再次点击重新展开')
    q('t3-sidebar-archive').querySelector('.t3-sidebar-archive__list').scrollTop = 120
    await wait(Number(window.__yanProbeHold ?? 5000))
    out.push('证据范围：隔离数据目录、注入会话数据、真实侧栏 DOM；未调模型。')
  } catch (error) {
    out.push(`  ✗ 场景异常：${error?.stack ?? error}`)
  }
  return out.join('\n')
})()
