import { runSuite } from './lib/test-suite.mjs'

const stubStore = {
  name: 'panel-layout-isolated',
  setup(build) {
    build.onResolve({ filter: /(\/state\/store|\/sidebar\/session-drag|\/split\/split-drag)$/ }, (args) => ({ path: args.path, namespace: 'panel-layout-stub' }))
    build.onLoad({ filter: /.*/, namespace: 'panel-layout-stub' }, () => ({
      contents: 'export const useStore = { getState: () => ({}) }; export const trackPointerDrag = () => {}; export const labelGhost = () => ({}); export const setSplitBadge = () => {}'
    }))
  }
}

await runSuite(import.meta.url, async (ok, compile) => {
  const store = new Map()
  globalThis.localStorage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)), removeItem: (key) => store.delete(key) }
  const rp = await compile('src/renderer/src/state/right-panel.ts')
  const pl = await compile('src/renderer/src/state/panel-layout.ts')
  const drag = await compile('src/renderer/src/features/workbench/panel-tab-drag.ts', { plugins: [stubStore] })
  const { panelNeedsSidebarRoom } = await compile('src/renderer/src/app/sidebar-yield.ts')

  const base = { viewport: 1600, open: true, rightColumns: 1, left: false, bottom: false, width: 720, leftWidth: 360 }
  const at = (row, extra = {}) => pl.panelLayout({ ...base, row, viewport: Math.max(row, extra.viewport ?? row), ...extra })
  const chat = (layout, row) => row - layout.left - layout.right

  const one = at(1100, { left: true })
  ok(one.mode === 'inline' && one.right === 360 && one.left === 260, '1100 宽、左磁贴 + 单列：右栏缩到 360、磁贴缩到 260', JSON.stringify(one))
  ok(chat(one, 1100) >= pl.CHAT_MIN_WITH_LEFT_PX, '1100 宽、左磁贴 + 单列：聊天列不低于 480', String(chat(one, 1100)))
  ok(one.rightDock >= one.right, '外层占位不小于右栏实际宽度，内部表面不越界')

  const two = at(1460, { left: true, rightColumns: 2, width: 360 })
  ok(two.mode === 'inline' && two.right === 720 && two.rightDock >= 720, '1460 宽、左磁贴 + 双列：右栏按两列最小 720 占位', JSON.stringify(two))
  ok(chat(two, 1460) >= pl.CHAT_MIN_WITH_LEFT_PX && two.left === 260, '1460 宽、左磁贴 + 双列：左磁贴让到 260，聊天不低于 480', String(chat(two, 1460)))

  let broken = ''
  for (let row = 500; row <= 2400 && !broken; row += 10) {
    for (const rightColumns of [0, 1, 2, 3]) {
      for (const left of [false, true]) {
        for (const bottom of [false, true]) {
          for (const open of [false, true]) {
            for (const width of [360, 720, 1400]) {
              for (const leftWidth of [260, 360, 900]) {
                const layout = pl.panelLayout({ row, viewport: row + 288, open, rightColumns, left, bottom, width, leftWidth })
                const shownRight = open ? layout.right : 0
                const tag = JSON.stringify({ row, rightColumns, left, bottom, open, width, leftWidth, layout })
                if (layout.mode === 'sheet') {
                  if (row >= layout.need || layout.left || layout.bottom) broken = `sheet 却放得下或仍显示磁贴 ${tag}`
                  continue
                }
                if (row < layout.need) broken = `放不下却并排 ${tag}`
                else if (row - layout.left - shownRight < layout.chatMin) broken = `聊天低于最小宽 ${tag}`
                else if (open && layout.right < layout.rightMin) broken = `右栏低于多列最小宽 ${tag}`
                else if (layout.rightDock < layout.right) broken = `外层占位小于内部宽 ${tag}`
                else if (left && (layout.left < 260 || layout.left > layout.leftMax)) broken = `左磁贴越界 ${tag}`
                else if (layout.room < layout.rightMin) broken = `拖宽上限低于最小宽 ${tag}`
                if (broken) break
              }
              if (broken) break
            }
          }
        }
      }
    }
  }
  ok(!broken, '行宽 500–2400、0–3 列、上下左磁贴的所有组合：并排时聊天、右栏、磁贴都不低于各自最小宽，sheet 时不在行内显示磁贴', broken)

  ok(at(892, { rightColumns: 2 }).mode === 'sheet', '892 宽放不下两列：改为 sheet，不让分栏盖住聊天')
  ok(at(780).mode === 'inline' && at(779).mode === 'sheet', '单列右栏门槛仍为 420 + 360')
  ok(at(700, { open: false }).mode === 'sheet' && at(800, { open: false }).mode === 'inline', '什么都没开时沿用单列门槛，收起过程中模式不跳变')
  const bottomOnly = at(603, { open: false, bottom: true })
  ok(bottomOnly.mode === 'inline' && bottomOnly.bottom && bottomOnly.need === 420, '只有下方磁贴、右栏收起：603 宽也能行内显示', JSON.stringify(bottomOnly))
  ok(at(700, { bottom: true }).mode === 'sheet', '下方磁贴 + 右栏在 700 宽放不下：整体改 sheet')
  const leftOnly = at(892, { open: false, left: true })
  ok(leftOnly.mode === 'inline' && leftOnly.left === 360 && leftOnly.need === 740, '只有左磁贴、右栏收起：892 宽显示 360 宽磁贴', JSON.stringify(leftOnly))
  const wide = at(1600, { width: 1400 })
  ok(wide.right === Math.floor(1600 * 0.7) && wide.room >= wide.right, '保存宽度过大时按视口 70% 封顶；用户主动拖宽（覆盖式）上限另算')

  const yieldFor = (windowWidth, layout) => panelNeedsSidebarRoom({ panelOpen: true, compact: false, windowWidth, sidebarWidth: 288, inlineMin: layout.need })
  ok(yieldFor(1100, at(811, { left: true })) === true, '左磁贴 + 单列在 1100 宽：侧栏让位后恰好并排，需要让位')
  ok(yieldFor(1000, at(711, { left: true })) === false, '左磁贴 + 单列在 1000 宽：让位也放不下，交给 sheet，不收侧栏')
  ok(yieldFor(1460, at(1171, { left: true, rightColumns: 2 })) === true && yieldFor(1800, at(1511, { left: true, rightColumns: 2 })) === false, '左磁贴 + 双列：门槛随列数变为 1460')

  let entry = rp.EMPTY_PANEL
  for (const kind of ['files', 'terminal', 'context']) entry = rp.upsertSurface(entry, rp.toolSurface(kind))
  const space = (row) => ({ row, viewport: row })
  const fit = (row) => (next) => pl.panelLayoutOf(next, next.open, space(row), { width: 720, leftWidth: 360 })
  const split = rp.splitSurface(entry, 'context')
  ok(rp.rightGroupCount(rp.panelGroups(split)) === 2, '准备：拆成两列')
  ok(drag.dropFits(fit(892), entry, split) === false, '892 宽：拆成两列会被迫改 sheet，拖拽不提供这个落点')
  ok(drag.dropFits(fit(1200), entry, split) === true, '1200 宽：两列放得下，提供落点')
  ok(drag.dropFits(fit(700), entry, split) === true, '本来就是 sheet：不额外拦截')
  const docked = rp.moveSurfaceToDock(entry, 'terminal', 'left')
  ok(drag.dropFits(fit(1000), entry, docked) === false && drag.dropFits(fit(1100), entry, docked) === true, '左磁贴 + 单列：1000 宽不提供，1100 宽提供')
  const box = drag.predictedColumnBox(split, 'context', { right: 1200, top: 0, height: 800 }, fit(1200)(split).right)
  ok(box && Math.abs(box.left + box.width + 8 - 1200) < 1 && box.width > 0, '拖拽预览的列宽取自同一布局函数', JSON.stringify(box))

  const twoTabs = rp.upsertSurface(rp.upsertSurface(rp.EMPTY_PANEL, rp.toolSurface('files')), rp.toolSurface('terminal'))
  const now = fit(1100)(twoTabs)
  const toLeft = drag.droppedEntry(twoTabs, 'terminal', { kind: 'dock', side: 'left' })
  const after = fit(1100)(toLeft)
  const chatRect = { left: 0, top: 0, width: 1100 - now.right, height: 800 }
  const leftPreview = drag.predictedDockBox({ columns: [{ left: chatRect.width, top: 0, width: now.right, height: 800 }], chat: chatRect, left: null, bottom: null }, { kind: 'dock', side: 'left' }, { left: after.left, bottom: 280, right: after.right })
  ok(after.mode === 'inline' && after.left === 260 && leftPreview.width + 16 === after.left, '1100 宽、单列两个标签、保存宽 720：左停靠预览宽等于放下后的磁贴宽 260', JSON.stringify({ now: now.right, after, leftPreview }))

  const bottomTile = { ...rp.moveSurfaceToDock(rp.upsertSurface(rp.EMPTY_PANEL, rp.toolSurface('files')), 'files', 'bottom'), open: false }
  ok(fit(603)(bottomTile).mode === 'inline', '准备：603 宽只有下磁贴、右栏收起，行内显示')
  const docked603 = rp.moveSurfaceToDock(bottomTile, 'files', 'left')
  const focused = rp.panelGroups(docked603)[rp.panelFocus(docked603)]
  ok(fit(603)(docked603).mode === 'sheet' && docked603.open && focused?.side === 'left' && docked603.active === 'files', '603 宽下磁贴改停左侧：布局变 sheet 时 sheet 打开并聚焦这张磁贴，内容不消失', JSON.stringify({ open: docked603.open, focus: rp.panelFocus(docked603), active: docked603.active }))
  const backRight = rp.moveSurfaceToRight({ ...docked603, open: false }, 'files')
  ok(backRight.open && rp.panelGroups(backRight)[rp.panelFocus(backRight)]?.surfaces.some((item) => item.id === 'files'), '磁贴移回右栏：右栏打开并聚焦它')

  const sheet = rp.focusGroup(split, 0)
  const step = rp.stepSurface(rp.stepSurface(sheet, 1), 1)
  ok(rp.panelGroups(step)[0].surfaces.some((item) => item.id === step.active) && rp.panelFocus(step) === 0, 'sheet 只显示当前列：Ctrl+PageDown 只在当前列内循环')
  const others = rp.closeOtherSurfaces(sheet, 'files')
  ok(others.surfaces.some((item) => item.id === 'context'), 'sheet 只显示当前列：关闭其他只关当前列，另一列保留')
  const column = rp.closeGroup(sheet, 0)
  ok(column.surfaces.map((item) => item.id).join(',') === 'context', 'sheet 里的“关闭全部”只关当前列')
  ok(rp.rightGroupCount(rp.panelGroups(rp.focusGroup(split, 1))) === 2, '切换到另一列不改分组，窗口变宽后恢复分栏')
})
