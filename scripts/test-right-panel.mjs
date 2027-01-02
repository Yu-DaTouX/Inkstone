import './lib/test-isolate.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  await runRightPanelTests(ok)
})

export async function runRightPanelTests(ok) {
  const dir = await mkdtemp(join(tmpdir(), 'inkstone-right-panel-'))
  const memory = new Map()
  const hadStorage = 'localStorage' in globalThis
  const previousStorage = globalThis.localStorage
  globalThis.localStorage = {
    getItem: (key) => (memory.has(key) ? memory.get(key) : null),
    setItem: (key, value) => memory.set(key, String(value)),
    removeItem: (key) => memory.delete(key)
  }
  memory.set('inkstone.v3.tileLayouts', JSON.stringify({ version: 1, sessions: { home: { tileLayout: { root: { kind: 'tile', tileId: 'chat' } } } }, order: ['home'], lastPaneFlexByKind: {} }))
  try {
    const outfile = join(dir, 'right-panel.mjs')
    await build({ entryPoints: ['src/renderer/src/state/right-panel.ts'], outfile, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
    const rp = await import(pathToFileURL(outfile).href)
    const batchFile = join(dir, 'frame-batch.mjs')
    await build({ entryPoints: ['src/renderer/src/app/frame-batch.ts'], outfile: batchFile, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
    const { createFrameBatch } = await import(pathToFileURL(batchFile).href)
    const frames = new Map()
    let nextFrame = 0
    const writes = []
    const batch = createFrameBatch((width) => writes.push(width), (callback) => {
      frames.set(++nextFrame, callback)
      return nextFrame
    }, (id) => frames.delete(id))
    batch.schedule(730)
    batch.schedule(780)
    batch.schedule(900)
    ok(frames.size === 1 && writes.length === 0, '拖宽：同帧只安排一次更新，事件路径不立即写宽')
    ;[...frames.values()][0]()
    ok(writes.join() === '900' && frames.size === 0, '拖宽：帧内只提交最新宽度')
    batch.schedule(880)
    batch.flush()
    ok(writes.join() === '900,880' && frames.size === 0, '拖宽：结束时保留最终宽度且撤销排队帧')
    batch.schedule(1000)
    batch.cancel()
    ok(frames.size === 0 && writes.join() === '900,880', '拖宽：重置前取消旧帧，避免旧值覆盖默认宽')
    batch.flush()
    ok(writes.length === 2, '拖宽：重复清理不会重复写入')
    let measurements = 0
    const measure = createFrameBatch(() => measurements++, (callback) => {
      frames.set(++nextFrame, callback)
      return nextFrame
    }, (id) => frames.delete(id))
    measure.schedule()
    measure.schedule()
    measure.schedule()
    ok(frames.size === 1, '布局测量：同帧多次通知只安排一次读取')
    ;[...frames.values()][0]()
    ok(measurements === 1 && frames.size === 0, '布局测量：无参数请求仍正确执行一次')
    const store = rp.useRightPanel

    ok(Object.keys(store.getState().byKey).length === 0, '右栏：旧分块布局存档不读入，初始为空')
    ok(rp.panelKeyFor('abc') === 's:abc' && rp.panelKeyFor(null) === 'home', '右栏：面板按会话分键')

    store.getState().open(rp.toolSurface('changes'))
    store.getState().open(rp.toolSurface('terminal'))
    store.getState().open(rp.toolSurface('preview'))
    let entry = rp.currentPanelEntry()
    ok(entry.open && entry.surfaces.map((s) => s.id).join() === 'changes,terminal,files' && entry.active === 'files', '右栏：打开标签追加并激活，preview 归入 files', entry)

    store.getState().open(rp.toolSurface('changes'))
    entry = rp.currentPanelEntry()
    ok(entry.surfaces.length === 3 && entry.active === 'changes', '右栏：重复打开只激活不重复')

    store.getState().close('changes')
    entry = rp.currentPanelEntry()
    ok(entry.active === 'terminal' && entry.surfaces.length === 2, '右栏：关闭当前标签后激活右侧邻居', entry)

    store.getState().step(1)
    ok(rp.currentPanelEntry().active === 'files', '右栏：键盘切到下一个标签')
    store.getState().step(1)
    ok(rp.currentPanelEntry().active === 'terminal', '右栏：切换循环回首个')

    store.getState().open(rp.pullRequestSurface(12, { title: 'Fix', state: 'open' }))
    store.getState().open(rp.pullRequestSurface(12, { tab: 'code' }))
    const pr = rp.currentPanelEntry().surfaces.find((s) => s.id === 'pr:12')
    ok(pr && pr.title === 'Fix' && pr.state === 'open' && pr.tab === 'code', 'PR 标签：更新分段保留标题与状态', pr)

    store.getState().move('pr:12', 0)
    ok(rp.currentPanelEntry().surfaces[0].id === 'pr:12', '右栏：标签可移动')

    store.getState().closeRight('pr:12')
    ok(rp.currentPanelEntry().surfaces.map((s) => s.id).join() === 'pr:12', '右栏：关闭右侧标签', rp.currentPanelEntry())

    store.getState().open(rp.toolSurface('logs'))
    store.getState().updateSurface('home', rp.pullRequestSurface(12, { title: 'Refreshed', state: 'merged' }))
    ok(rp.currentPanelEntry().active === 'logs' && rp.currentPanelEntry().surfaces[0].title === 'Refreshed', 'PR 后台元信息更新不抢活动标签')
    store.getState().setOpen(false)
    store.getState().updateSurface('home', rp.pullRequestSurface(12, { state: 'closed' }))
    ok(!rp.currentPanelEntry().open && rp.currentPanelEntry().active === 'logs', 'PR 后台元信息更新不重新展开面板')
    store.getState().load('background-test')
    store.getState().open(rp.toolSurface('files'))
    store.getState().updateSurface('home', rp.pullRequestSurface(12, { title: 'Late response' }))
    ok(rp.currentPanelEntry().active === 'files' && store.getState().byKey.home.surfaces[0].title === 'Late response', '跨会话 PR 回执只更新捕获的面板')
    store.getState().updateSurface('missing', rp.pullRequestSurface(99, { title: 'Gone' }))
    ok(!store.getState().byKey.missing, '迟到回执不重新创建已删除面板')
    store.getState().load(null)
    store.getState().close('pr:12')
    store.getState().updateSurface('home', rp.pullRequestSurface(12, { title: 'Gone' }))
    ok(!rp.currentPanelEntry().surfaces.some((surface) => surface.id === 'pr:12'), '迟到回执不重新创建已关闭标签')
    store.getState().close('logs')
    store.getState().open(rp.pullRequestSurface(12))

    store.getState().open(rp.subagentSurface('r1'))
    store.getState().replace('subagent:r1', rp.subagentSurface('r2'))
    ok(rp.currentPanelEntry().surfaces.map((s) => s.id).join() === 'pr:12,subagent:r2' && rp.currentPanelEntry().active === 'subagent:r2', '右栏：子代理标签原位替换')

    store.getState().setMaximized(true)
    store.getState().setOpen(false)
    ok(!rp.currentPanelEntry().open && !rp.currentPanelEntry().maximized, '右栏：收起面板同时取消最大化')

    store.getState().load('closed-home')
    ok(rp.currentPanelEntry().surfaces.length === 0 && !rp.currentPanelEntry().open, '右栏：首页面板已收起时，新会话不带入它的标签', rp.currentPanelEntry())
    store.getState().load(null)
    store.getState().setOpen(true)

    store.getState().load('s1')
    ok(store.getState().key === 's:s1' && rp.currentPanelEntry().surfaces.length === 2, '右栏：首个会话继承首页面板')
    ok(rp.currentPanelEntry().open && !store.getState().byKey.home, '右栏：首页面板展开时随新会话移走，首页不留副本', store.getState().byKey.home)
    store.getState().load(null)
    store.getState().load('s1-next')
    ok(rp.currentPanelEntry().surfaces.length === 0, '右栏：下一个新会话不再重复带入同一批标签', rp.currentPanelEntry())
    store.getState().load('s1')
    store.getState().closeAll()
    ok(rp.currentPanelEntry().surfaces.length === 0 && !rp.currentPanelEntry().open, '右栏：关闭全部后收起')
    store.getState().load('s2')
    ok(rp.currentPanelEntry().surfaces.length === 0, '右栏：其他会话不串用首页面板以外的状态')
    store.getState().open(rp.subagentSurface('gone'))
    store.getState().drop(['subagent:gone', 'subagent:r2'])
    ok(rp.currentPanelEntry().surfaces.length === 0 && (store.getState().byKey.home?.surfaces ?? []).every((s) => s.id !== 'subagent:r2'), '右栏：子代理消失后从所有会话的面板移除')

    store.getState().setWidth(900)
    store.getState().open(rp.toolSurface('files'))
    store.getState().open(rp.toolSurface('changes'))
    store.getState().setOpen(false)
    store.getState().setOpen(true)
    ok(store.getState().width === 900, '右栏：开关与切换标签不改宽度', store.getState().width)
    store.getState().setWidth(10)
    ok(store.getState().width === rp.PANEL_WIDTH_MIN, '右栏：宽度有下限')
    ok(rp.clampPanelWidth(900, 500) === 500, '右栏：宽度受可用空间限制')
    ok(rp.panelMaxWidth(1330) === 1330 && rp.panelRoom(2000, 1750, 420) === 1330 && rp.panelRoom(1000, 900, 420) === 480, '右栏：上限取视口 70% 与行宽减对话最小宽度中较小者')
    ok(rp.PANEL_WIDTH_DEFAULT === 720, '右栏：默认宽度 720', rp.PANEL_WIDTH_DEFAULT)
    ok(rp.sanitizeRightPanel({ version: 1, width: 0, byKey: {}, order: [] }).width === rp.PANEL_WIDTH_DEFAULT, '存档：异常宽度回到默认')

    const saved = rp.sanitizeRightPanel({
      version: 1,
      width: 512,
      byKey: {
        's:a': { open: true, active: 'nope', maximized: true, surfaces: [{ kind: 'changes' }, { kind: 'changes' }, { kind: 'pullRequest', number: -1 }, { kind: 'file', path: 'C:/x/a.md' }, { kind: 'subagent', runId: '../bad' }, { kind: 'mystery' }] },
        's:b': { open: false, surfaces: [] }
      },
      order: ['s:a', 's:b']
    })
    ok(saved.width === 512 && saved.order.join() === 's:a', '存档：空面板丢弃', saved)
    ok(saved.byKey['s:a'].surfaces.map((s) => s.id).join() === 'changes,file:C:/x/a.md' && saved.byKey['s:a'].active === 'file:C:/x/a.md', '存档：非法标签丢弃，活动标签回退到最后一个', saved.byKey['s:a'])
    ok(rp.sanitizeRightPanel({ version: 2, byKey: { home: {} } }).order.length === 0, '存档：版本不符整体丢弃')
    const tabs = [{ kind: 'files' }, { kind: 'browser' }]
    const bootWith = async (open) => {
      memory.set(rp.RIGHT_PANEL_STORAGE_KEY, JSON.stringify({ version: 1, width: 720, order: ['home', 's:kept'], byKey: { home: { open, active: 'browser', surfaces: tabs }, 's:kept': { open: false, active: 'files', surfaces: tabs } } }))
      return (await import(`${pathToFileURL(outfile).href}?home-open=${open}`)).useRightPanel.getState()
    }
    const residue = await bootWith(false)
    ok(!residue.byKey.home && !residue.order.includes('home') && residue.byKey['s:kept']?.surfaces.length === 2, '存档：启动时丢弃已收起的首页残留，会话自己的标签保留', residue.byKey)
    ok((await bootWith(true)).byKey.home?.surfaces.length === 2, '存档：仍展开的首页面板照常恢复')
    const many = { version: 1, width: 400, byKey: {}, order: [] }
    for (let i = 0; i < 130; i++) many.byKey[`s:${i}`] = { open: true, active: 'files', surfaces: [{ kind: 'files' }] }
    ok(rp.sanitizeRightPanel(many).order.length === rp.RIGHT_PANEL_MAX_SESSIONS, '存档：会话数量有上限')

    store.getState().load('cols')
    store.getState().open(rp.toolSurface('browser'))
    store.getState().open(rp.toolSurface('files'))
    store.getState().split('files')
    let cols = rp.currentPanelEntry()
    ok(rp.panelGroups(cols).map((g) => g.surfaces.map((s) => s.id).join()).join('|') === 'browser|files' && cols.focus === 1 && cols.active === 'files', '分列：拆到右侧新列并聚焦', cols)
    ok(cols.surfaces.map((s) => s.id).join() === 'browser,files', '分列：surfaces 为所有列的并集', cols)
    ok(!rp.canSplitSurface(cols, 'files'), '分列：最右列只有一个标签时不能再拆')
    store.getState().open(rp.toolSurface('terminal'))
    ok(rp.panelGroups(rp.currentPanelEntry())[1].surfaces.map((s) => s.id).join() === 'files,terminal', '分列：新标签进入聚焦列')
    store.getState().activate('browser')
    cols = rp.currentPanelEntry()
    ok(cols.focus === 0 && cols.active === 'browser' && rp.panelGroups(cols)[1].active === 'terminal', '分列：激活其他列标签切换聚焦，另一列保持当前项', cols)
    store.getState().step(1)
    ok(rp.currentPanelEntry().active === 'browser', '分列：键盘切换只在聚焦列内循环')
    store.getState().resizeGroups(0, 0.7)
    const sizes = rp.panelGroups(rp.currentPanelEntry()).map((g) => g.size)
    ok(Math.abs(sizes[0] / (sizes[0] + sizes[1]) - 0.7) < 1e-6, '分列：列宽按比例调整', sizes)
    store.getState().moveToGroup('browser', 1, 0)
    cols = rp.currentPanelEntry()
    ok(rp.panelGroups(cols).length === 1 && cols.surfaces.map((s) => s.id).join() === 'browser,files,terminal' && cols.active === 'browser', '分列：移走最后一个标签后空列消失', cols)
    store.getState().split('terminal')
    store.getState().closeGroup(1)
    cols = rp.currentPanelEntry()
    ok(rp.panelGroups(cols).length === 1 && cols.focus === 0 && cols.surfaces.map((s) => s.id).join() === 'browser,files', '分列：关闭整列只关该列标签', cols)
    store.getState().split('files')
    store.getState().close('files')
    cols = rp.currentPanelEntry()
    ok(rp.panelGroups(cols).length === 1 && cols.focus === 0 && cols.active === 'browser' && cols.open, '分列：关闭聚焦列最后一个标签后回到左列', cols)
    store.getState().split('browser')
    ok(rp.panelGroups(rp.currentPanelEntry()).length === 1, '分列：只有一个标签时不拆')
    store.getState().open(rp.toolSurface('logs'))
    store.getState().split('logs')
    const restored = rp.sanitizeRightPanel({ version: 1, width: 900, byKey: { 's:cols': JSON.parse(JSON.stringify(rp.currentPanelEntry())) }, order: ['s:cols'] }).byKey['s:cols']
    ok(rp.panelGroups(restored).length === 2 && restored.focus === 1 && restored.active === 'logs', '存档：分列与聚焦可恢复', restored)
    const layout = () => rp.panelGroups(rp.currentPanelEntry()).map((g) => g.surfaces.map((s) => s.id).join()).join('|')
    store.getState().moveToGroup('browser', 9)
    ok(layout() === 'logs|browser' && rp.currentPanelEntry().focus === 1, '分列：单标签列拖到另一侧边缘等于调换列顺序', layout())
    const before = rp.currentPanelEntry()
    store.getState().moveToGroup('browser', 9)
    ok(rp.currentPanelEntry() === before, '分列：拖到自己所在侧的边缘不变')
    store.getState().open(rp.toolSurface('files'))
    store.getState().moveToGroup('files', -1)
    ok(layout() === 'files|logs|browser' && rp.currentPanelEntry().focus === 0, '分列：多标签列的标签拖到左边缘新开一列', layout())
    const total = rp.panelGroups(rp.currentPanelEntry()).reduce((sum, g) => sum + g.size, 0)
    ok(Math.abs(total - 3) < 1e-6, '分列：列权重归一为列数，不会越拆越小', total)
    ok(rp.panelGroups(rp.currentPanelEntry()).every((g) => Math.abs(g.size - 1) < 1e-6), '分列：新建列后各列均分，不把来源列对半切', rp.panelGroups(rp.currentPanelEntry()).map((g) => g.size))
    store.getState().load('even')
    store.getState().open(rp.toolSurface('browser'))
    store.getState().open(rp.toolSurface('files'))
    store.getState().open(rp.toolSurface('logs'))
    store.getState().split('logs')
    store.getState().resizeGroups(0, 0.8)
    store.getState().activate('files')
    store.getState().split('files')
    ok(rp.panelGroups(rp.currentPanelEntry()).map((g) => g.size.toFixed(3)).join() === '1.000,1.000,1.000', '分列：已调过宽度后再拆，三列重新均分', rp.panelGroups(rp.currentPanelEntry()).map((g) => g.size))
    const dup = rp.sanitizeRightPanel({ version: 1, width: 900, byKey: { x: { open: true, focus: 5, groups: [{ active: 'files', surfaces: [{ kind: 'files' }], size: -1 }, { active: 'files', surfaces: [{ kind: 'files' }], size: 2 }] } }, order: ['x'] }).byKey.x
    ok(rp.panelGroups(dup).length === 1 && rp.panelGroups(dup)[0].size === 1 && dup.focus === 0, '存档：跨列重复标签与异常列宽被清理', dup)

    const termSaved = rp.sanitizeRightPanel({
      version: 1,
      width: 720,
      order: ['s:term'],
      byKey: {
        's:term': {
          open: true,
          groups: [
            { active: 'terminal', surfaces: [{ kind: 'terminal' }, { kind: 'terminalTab', terminalId: '../bad' }, { kind: 'terminalTab', terminalId: 'term-1', title: 'pwsh' }], size: 1 },
            { active: 'term:term-2', surfaces: [{ kind: 'terminalTab', terminalId: 'term-2', title: 'node' }], size: 1, side: 'left' }
          ]
        }
      }
    }).byKey['s:term']
    ok(rp.terminalTabIds(termSaved).join() === 'term-1,term-2', '存档：保留合法 terminalTab 并丢弃非法 terminalId', termSaved)
    ok(termSaved.surfaces.find((s) => s.id === 'term:term-1')?.title === 'pwsh', '存档：保留 terminalTab 标题', termSaved)

    let nearBase = rp.EMPTY_PANEL
    nearBase = rp.upsertSurface(nearBase, rp.toolSurface('files'))
    nearBase = rp.upsertSurface(nearBase, rp.toolSurface('terminal'))
    nearBase = rp.splitSurface(nearBase, 'terminal')
    const inserted = rp.insertSurfaceNear(nearBase, rp.terminalTabSurface('t1', 'bash'), 'terminal')
    ok(rp.panelGroups(inserted)[1].surfaces.map((s) => s.id).join() === 'terminal,term:t1' && inserted.active === 'terminal', 'insertSurfaceNear：插到目标所在列且不抢焦点', inserted)
    ok(rp.insertSurfaceNear(inserted, rp.terminalTabSurface('t1', 'bash'), 'terminal') === inserted, 'insertSurfaceNear：已存在时不变')
    const fallback = rp.insertSurfaceNear(nearBase, rp.terminalTabSurface('t2', 'zsh'), 'missing')
    ok(rp.terminalTabIds(fallback).join() === 't2' && fallback.active === 'terminal', 'insertSurfaceNear：找不到邻近项时回退追加且不抢活动项', fallback)

    const compactFile = join(dir, 'tab-strip-compact.mjs')
    await build({ entryPoints: ['src/renderer/src/t3/components/right-panel/tab-strip-compact.ts'], outfile: compactFile, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
    const compact = await import(pathToFileURL(compactFile).href)
    const room = compact.availableTabStripRoom({ stripClientWidth: 420, stripPaddingInline: 0, gap: 4, addWidth: 28, scrollChrome: 0 })
    ok(room === 388, '标签条可用宽度扣除新建按钮与间距', room)
    ok(compact.shouldEnterCompact({ on: false, need: 0 }, { stripWidth: 260, viewportWidth: 220, scrollWidth: 320, availableRoom: 220 }), '溢出时进入紧凑图标模式')
    ok(!compact.shouldEnterCompact({ on: false, need: 0 }, { stripWidth: 0, viewportWidth: 0, scrollWidth: 320, availableRoom: 0 }), '隐藏状态零宽不误判进入紧凑模式')
    ok(!compact.shouldExitCompact({ on: true, need: 320 }, { stripWidth: 350, viewportWidth: 140, scrollWidth: 140, availableRoom: 320 }), '变宽未超滞回缓冲时保持紧凑，避免边界抖动')
    ok(compact.shouldExitCompact({ on: true, need: 320 }, { stripWidth: 360, viewportWidth: 140, scrollWidth: 140, availableRoom: 324 }), '即使滚动视口仍缩在紧凑宽，只要标签条可用宽足够即自动展开')
    ok(!compact.shouldExitCompact({ on: true, need: 320 }, { stripWidth: 0, viewportWidth: 0, scrollWidth: 0, availableRoom: 400 }), '零宽隐藏时不误展开')
    const active = (idle, availableRoom = 147, viewportWidth = 98) => compact.compactActiveRoom({ availableRoom, idleWidth: idle * 30, neighborWidth: 30, viewportWidth, fadeWidth: 12 })
    ok(active(1).fits && active(1).room === 117, '右栏最窄、两个终端：当前标签让出一个图标的位置，第一个标签看得到', active(1))
    ok(active(2).fits && active(2).room === 87, '右栏最窄、三个终端：三个标签都看得到', active(2))
    ok(!active(4).fits && active(4).room === compact.TAB_ACTIVE_MIN, '摆不下时当前标签不小于图标加几个字，其余靠滚动和全部标签', active(4))
    ok(active(0).fits && active(0).room === 147, '只有一个标签时用满整条', active(0))
  } finally {
    if (hadStorage) globalThis.localStorage = previousStorage
    else delete globalThis.localStorage
    await rm(dir, { recursive: true, force: true })
  }
}
