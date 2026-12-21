import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { stepSidebarYield, panelNeedsSidebarRoom, sidebarYieldHolds } = await compile('src/renderer/src/app/sidebar-yield.ts')
  const { panelLayout, panelExitFits } = await compile('src/renderer/src/state/panel-layout.ts')
  const room = (windowWidth, extra = {}) => panelNeedsSidebarRoom({ panelOpen: true, compact: false, windowWidth, sidebarWidth: 288, inlineMin: 780, ...extra })
  ok(room(1000) === true, '1000 宽、侧栏 288 时打开右栏需要让出侧栏')
  ok(room(1200) === false, '够宽时不动侧栏')
  ok(room(700) === false, '收起侧栏也放不下时不收，交给浮层')
  ok(room(1000, { panelOpen: false }) === false, '右栏没开不需要')
  ok(room(1000, { compact: true }) === false, '窄窗口侧栏本来就是抽屉')

  let state = { needed: false, yielded: false }
  let step = stepSidebarYield(state, true, true)
  ok(step.open === false && step.state.yielded, '需要空间且侧栏开着：先收起侧栏')
  state = step.state
  step = stepSidebarYield(state, true, false)
  ok(step.open === undefined && step.state.yielded, '收起后保持记录')
  state = step.state
  step = stepSidebarYield(state, false, false)
  ok(step.open === true && !step.state.yielded, '右栏关掉后恢复侧栏')

  state = stepSidebarYield({ needed: false, yielded: false }, true, true).state
  state = stepSidebarYield(state, true, true).state
  ok(!state.yielded, '用户自己又打开侧栏后不再管它')
  step = stepSidebarYield(state, false, true)
  ok(step.open === undefined, '之后关右栏也不动侧栏')

  step = stepSidebarYield({ needed: false, yielded: false }, true, false)
  ok(step.open === undefined && !step.state.yielded, '侧栏本来就收着：不记账，关右栏时也不打开')
  state = stepSidebarYield({ needed: false, yielded: false }, true, true).state
  step = stepSidebarYield(state, false, false, true)
  ok(step.open === undefined && !step.state.yielded, '窗口缩成抽屉模式时不弹出抽屉')
  // 按 ShellV3 的同一套公式逐次渲染：让位、挂右栏、退场、恢复侧栏串成先后两步，中间不出现 Sheet，也不在右栏退场中恢复侧栏
  const SW = 288
  const shell = ({ width, columns = 1, left = false }) => {
    const s = { width, sidebarOpen: true, sideLeaving: false, panelOpen: false, panelLeaving: false, prevInline: false, yieldRef: { needed: false, yielded: false }, exit: null, frames: [] }
    const base = { rightColumns: columns, left, bottom: false, width: 360, leftWidth: 260 }
    const render = (label) => {
      const reserves = s.sidebarOpen || s.sideLeaving
      const need = panelLayout({ ...base, viewport: s.width, row: s.width, open: s.panelOpen }).need
      const wanted = panelNeedsSidebarRoom({ panelOpen: s.panelOpen || left, compact: false, windowWidth: s.width, sidebarWidth: SW, inlineMin: need })
      const held = sidebarYieldHolds(s.yieldRef, s.panelOpen && wanted, s.sidebarOpen, reserves)
      const shown = s.panelOpen && !held
      const row = Math.max(0, s.width - (reserves ? SW + 1 : 0))
      const live = panelLayout({ ...base, viewport: s.width, row, open: shown })
      const inline = shown && live.mode === 'inline'
      if (inline) s.exit = { layout: live, wanted }
      const stale = !inline && !!s.exit && !panelExitFits(s.exit.layout, row, { left, bottom: false })
      if (s.prevInline && !inline && !shown && !stale) s.panelLeaving = true
      if (inline || stale) s.panelLeaving = false
      s.prevInline = inline
      const exit = !shown && s.panelLeaving ? s.exit : null
      const layout = exit?.layout ?? live
      const mode = held ? 'inline' : layout.mode
      const frame = {
        label,
        held,
        stale,
        panel: shown ? layout.mode : exit ? 'leaving-' + layout.mode : 'closed',
        right: shown || exit ? layout.right : 0,
        left: shown || exit ? layout.left : 0,
        dockLeft: mode === 'inline' ? layout.left : 0,
        chat: row - (mode === 'inline' ? layout.left : 0) - (shown || exit ? layout.right : 0),
        sidebar: s.sidebarOpen ? 'open' : s.sideLeaving ? 'leaving' : 'closed'
      }
      s.frames.push(frame)
      const step = stepSidebarYield(s.yieldRef, wanted || !!exit?.wanted, s.sidebarOpen, false)
      s.yieldRef = step.state
      if (step.open !== undefined && step.open !== s.sidebarOpen) {
        s.sideLeaving = !step.open
        s.sidebarOpen = step.open
      }
      return frame
    }
    return {
      s,
      render,
      openPanel: () => { s.panelOpen = true; render('open'); return render('after-yield') },
      closePanel: () => { s.panelOpen = false; return render('close') },
      sideLeft: () => { s.sideLeaving = false; return render('side-left') },
      panelLeft: () => { s.panelLeaving = false; return render('panel-left') }
    }
  }
  const noSheet = (frames) => frames.every((f) => f.panel !== 'sheet' && f.panel !== 'leaving-sheet')

  {
    const ui = shell({ width: 1000 })
    ui.render('idle')
    const opening = ui.openPanel()
    ok(opening.held && opening.panel === 'closed' && opening.sidebar === 'leaving', '1000px 单列：侧栏淡出期间右栏先不挂')
    const mounted = ui.sideLeft()
    ok(mounted.panel === 'inline' && mounted.sidebar === 'closed', '侧栏让完位才挂成 inline')
    const leaving = ui.closePanel()
    ok(leaving.panel === 'leaving-inline' && leaving.sidebar === 'closed' && leaving.right === mounted.right, '关右栏：退场保留 inline 和原宽度，侧栏还不回来')
    ui.render('still-leaving')
    ok(ui.s.frames.at(-1).sidebar === 'closed', '右栏退场中再渲染也不恢复侧栏')
    ui.panelLeft()
    const restored = ui.render('restored')
    ok(restored.panel === 'closed' && restored.sidebar === 'open', '右栏卸载后侧栏才恢复')
    ok(noSheet(ui.s.frames), '整个过程中不出现 Sheet', ui.s.frames)
  }

  {
    const ui = shell({ width: 1200, columns: 2 })
    ui.render('idle')
    ui.openPanel()
    const mounted = ui.sideLeft()
    ok(mounted.panel === 'inline' && mounted.right >= 720, '双列门槛 1140：1200px 让位后并排两列')
    ui.closePanel()
    ui.panelLeft()
    ok(ui.render('restored').sidebar === 'open' && noSheet(ui.s.frames), '双列关闭后恢复侧栏，过程无 Sheet', ui.s.frames)
    const narrow = shell({ width: 1100, columns: 2 })
    narrow.render('idle')
    const sheet = narrow.openPanel()
    ok(!sheet.held && sheet.panel === 'sheet' && sheet.sidebar === 'open', '双列在 1100px 收起侧栏也放不下：不让位，直接 Sheet')
  }

  {
    const ui = shell({ width: 1200, left: true })
    ui.render('idle')
    const opening = ui.openPanel()
    ok(opening.held && opening.panel === 'closed', '左磁贴门槛 1100：侧栏让位期间右栏先不挂')
    const mounted = ui.sideLeft()
    ok(mounted.panel === 'inline' && mounted.left >= 260, '让位后右栏与左磁贴一起并排')
    const leaving = ui.closePanel()
    ok(leaving.panel === 'leaving-inline' && leaving.left === mounted.left && leaving.right === mounted.right, '退场保留磁贴分配')
  }

  {
    const ui = shell({ width: 1000 })
    ui.render('idle')
    ui.openPanel()
    const back = ui.closePanel()
    const next = ui.render('reversed')
    ok(back.panel === 'closed' && next.sidebar === 'open' && ui.s.frames.every((f) => f.panel === 'closed'), '中途反向（侧栏淡出中又关右栏）：侧栏直接回来，右栏从未挂出', ui.s.frames)
  }

  {
    const ui = shell({ width: 1000 })
    ui.render('idle')
    ui.openPanel()
    ui.sideLeft()
    ui.closePanel()
    ui.s.panelOpen = true
    const reopened = ui.render('reopen')
    ok(!reopened.held && reopened.panel === 'inline' && reopened.sidebar === 'closed', '中途反向（右栏退场中又打开）：直接回到 inline，侧栏不动')
    ok(noSheet(ui.s.frames), '反向过程无 Sheet', ui.s.frames)
  }

  {
    const ui = shell({ width: 1000 })
    ui.render('idle')
    ui.openPanel()
    ui.sideLeft()
    ui.s.sidebarOpen = true
    const manual = ui.render('user-opens-sidebar')
    ok(!manual.held && manual.panel === 'sheet', '用户在右栏开着时手动展开侧栏：尊重用户，右栏改 Sheet')
    ui.closePanel()
    ui.panelLeft()
    ok(ui.render('after').sidebar === 'open', '之后关右栏侧栏保持打开')
  }

  {
    const ui = shell({ width: 1200, left: true })
    const before = ui.render('idle')
    ok(before.dockLeft >= 260 && before.panel === 'closed', '只有左磁贴时侧栏开着并排')
    const opening = ui.openPanel()
    ok(opening.held && opening.dockLeft === before.dockLeft && opening.chat >= 480, '等让位期间左磁贴照常显示、宽度不变，聊天列不小于 480', ui.s.frames)
    ok(ui.s.frames.every((f) => f.dockLeft > 0), '让位前后每一帧左磁贴都在（不卸载）', ui.s.frames)
  }

  {
    const ui = shell({ width: 1000 })
    ui.render('idle')
    ui.s.sidebarOpen = false
    ui.s.sideLeaving = true
    ui.render('user-closes-sidebar')
    const opening = ui.openPanel()
    ok(opening.held && opening.panel === 'closed' && opening.sidebar === 'leaving', '手动收侧栏后侧栏还在淡出占宽时开右栏：同样等待，不先开 Sheet')
    const mounted = ui.sideLeft()
    ok(mounted.panel === 'inline', '侧栏退完直接 inline')
    ok(noSheet(ui.s.frames), '手动收起再开右栏全过程无 Sheet', ui.s.frames)
    const tooWide = shell({ width: 700 })
    tooWide.render('idle')
    tooWide.s.sidebarOpen = false
    tooWide.s.sideLeaving = true
    const sheet = tooWide.openPanel()
    ok(!sheet.held, '侧栏退完也放不下时不等待')
  }

  {
    const ui = shell({ width: 1000 })
    ui.render('idle')
    ui.openPanel()
    ui.sideLeft()
    const leaving = ui.closePanel()
    ok(leaving.panel === 'leaving-inline', '前提：右栏在退场')
    ui.s.sidebarOpen = true
    const reopened = ui.render('user-opens-sidebar-mid-exit')
    ok(reopened.stale && reopened.panel === 'closed' && reopened.right === 0 && reopened.sidebar === 'open', '退场中手动展开侧栏：聊天列会小于最小宽，旧退场当帧结束', ui.s.frames)
    ok(ui.render('after').panel === 'closed', '结束后不再回到退场')
  }

  {
    const ui = shell({ width: 1200, left: true })
    ui.render('idle')
    ui.openPanel()
    const mounted = ui.sideLeft()
    ui.closePanel()
    ui.s.width = 1000
    const shrunk = ui.render('shrink-mid-exit')
    ok(mounted.panel === 'inline' && shrunk.stale && shrunk.panel === 'closed', '退场中缩窗到放不下快照（聊天列 <480）：立即结束退场并重算', ui.s.frames)
    const ok2 = shell({ width: 1200 })
    ok2.render('idle')
    ok2.openPanel()
    ok2.sideLeft()
    ok2.closePanel()
    ok2.s.width = 1180
    const still = ok2.render('small-shrink')
    ok(!still.stale && still.panel === 'leaving-inline', '缩窗后仍放得下：照常退场，不提前结束')
  }
})
