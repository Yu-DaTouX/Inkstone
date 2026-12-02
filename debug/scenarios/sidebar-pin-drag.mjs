export const meta = { description: '项目侧栏：运行结束置于顶部、打开后归位、拖拽置顶、项目会话按 6 条展开' }

export default async function run({ cdp, sleep, waitFor, newSession, turn, check, shot, box }) {
  const ev = (expression) => cdp.evaluate(expression)
  const row = `document.querySelector('[data-sidebar-row="local:' + CSS.escape(window.__sidebarCaseId) + '"]')`
  const project = JSON.stringify(box.project)
  await waitFor(`s.conn === 'ready' && s.settings?.projects.some(p => p.cwd === ${project})`)
  await ev(`window.__yanStore.getState().patchSettings({ lang: 'zh-CN' })`)
  await newSession(box.project)
  await ev(`window.__sidebarCaseId = window.__yanStore.getState().session.sessionId`)
  await turn('侧栏完成和置顶回归 HOLD3000', {
    during: async () => {
      await waitFor(`${row}?.dataset.sidebarParent === 'shelf:working'`)
      check('项目会话运行时在运行分组', true)
    }
  })
  await waitFor(`${row}?.querySelector('.t3-status--done')?.textContent === '已完成'`)
  check('当前会话完成后保留在首行，显示已完成和勾选图标', await ev(`(() => { const row = ${row}; return row === row.closest('ul').querySelector('[data-sidebar-row]') && !!row.querySelector('.t3-status--done svg'); })()`))
  await shot('sidebar-completed')
  await ev(`${row}.click()`)
  await waitFor(`${row}?.dataset.sidebarParent?.startsWith('folder:')`)
  check('点击完成卡才归回项目文件夹', true)

  const pointOf = (expression) => ev(`(() => { const r = (${expression}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`)
  await sleep(350)
  const point = await pointOf(row)
  const press = async () => {
    await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
    await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, ...point })
  }
  const move = (x, y) => cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 })
  const release = (target) => cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, ...target })
  const glideTo = async (target, start = point) => {
    for (let step = 1; step <= 8; step++) {
      await move(start.x + (target.x - start.x) * step / 8, start.y + (target.y - start.y) * step / 8)
      await sleep(25)
    }
  }
  const quote = await pointOf(`document.querySelector('[data-session-quote-drop]')`)
  const beforeQuote = await ev(`window.__yanStore.getState().attachments.length`)
  await press()
  await glideTo(quote)
  await waitFor(`!!document.querySelector('[data-session-quote-drop][data-quote-over]')`, 3000)
  await release(quote)
  await waitFor(`s.attachments.length > ${beforeQuote}`, 5000)
  check('项目会话仍可拖到输入框作为引用', true)

  await newSession(box.project)
  await sleep(350)
  const resting = await ev(`(() => { const r = (${row}).getBoundingClientRect(); const chat = document.querySelector('.v3-chat').getBoundingClientRect(); return { row: { x: r.left + r.width / 2, y: r.top + r.height / 2, top: r.top }, chat: { left: chat.left, top: chat.top, width: chat.width, height: chat.height } }; })()`)
  const dragFrom = { x: resting.row.x, y: resting.row.y }
  await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...dragFrom })
  await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, ...dragFrom })
  const outsidePoints = [
    { name: 'left-split', x: resting.chat.left + Math.max(24, resting.chat.width * 0.2), y: resting.chat.top + resting.chat.height * 0.25 },
    { name: 'middle-hint', x: resting.chat.left + resting.chat.width * 0.42, y: resting.chat.top + resting.chat.height * 0.25 },
    { name: 'right-split', x: resting.chat.left + resting.chat.width * 0.75, y: resting.chat.top + resting.chat.height * 0.25 },
    { name: 'top-bar', x: resting.chat.left + resting.chat.width * 0.5, y: Math.max(8, resting.chat.top - 12) },
    { name: 'middle-hint-again', x: resting.chat.left + resting.chat.width * 0.42, y: resting.chat.top + resting.chat.height * 0.25 }
  ]
  const samples = []
  let prevPt = dragFrom
  for (const pt of outsidePoints) {
    await glideTo(pt, prevPt)
    await sleep(60)
    prevPt = pt
    const state = await ev(`(() => { const el = ${row}; const r = el.getBoundingClientRect(); const badge = document.querySelector('[data-testid="v3-split-drop-badge"]'); return { top: Math.round(r.top), boundary: !!document.querySelector('[data-testid="sidebar-pinned-header"] .sidebar-drag-boundary-label'), hint: badge ? badge.hasAttribute('data-hint') : null }; })()`)
    samples.push({ name: pt.name, ...state })
    if (pt.name === 'middle-hint') await shot('sidebar-outside-drag-hint')
  }
  await release(prevPt)
  await sleep(200)
  const settledAfterDeadZone = await ev(`window.__yanStore.getState().sessions.find(item => item.id === window.__sidebarCaseId)`)
  check(
    '拖出左栏经过分屏提示区与空白区时，左栏会话行不跳动且不弹出置顶边界',
    samples.every((item) => !item.boundary && Math.abs(item.top - Math.round(resting.row.top)) <= 1),
    { restingTop: Math.round(resting.row.top), samples }
  )
  check(
    '在分屏空白区松手不会误触发置顶或归档',
    settledAfterDeadZone && !settledAfterDeadZone.pinned && !settledAfterDeadZone.archivedAt,
    settledAfterDeadZone
  )

  const pinPoint = await pointOf(row)
  const pressRow = async () => {
    await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...pinPoint })
    await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, ...pinPoint })
  }
  await sleep(350)
  await pressRow()
  const start = { x: pinPoint.x, y: pinPoint.y - 24 }
  await glideTo(start, pinPoint)
  await waitFor(`!!document.querySelector('[data-testid="sidebar-pinned-header"] .sidebar-drag-boundary-label')`, 3000)
  const beforeDrag = await pointOf(row)
  const label = await pointOf(`document.querySelector('[data-testid="sidebar-pinned-header"] .sidebar-drag-boundary-label')`)
  const target = { x: pinPoint.x, y: label.y }
  await glideTo(target, start)
  await sleep(150)
  const moved = await pointOf(row)
  check('项目行随指针向上移动', moved.y < beforeDrag.y - 6, { before: beforeDrag.y, after: moved.y })
  await release(target)
  await waitFor('s.sessions.some(item => item.id === window.__sidebarCaseId && item.pinned)', 5000)
  await waitFor(`!!${row}?.querySelector('.t3-thread-row__title-row .t3-thread-row__unpin')`)
  check('向上放入置顶区可完成首次置顶，图钉在时间下方', await ev(`(() => { const row = ${row}; const time = row.querySelector('.t3-thread-row__time').getBoundingClientRect(); const pin = row.querySelector('.t3-thread-row__unpin').getBoundingClientRect(); return pin.top >= time.bottom; })()`))

  const inject = `(() => { const store = window.__yanStore, s = store.getState(), p = s.settings.projects.find(p => p.cwd === ${project}); const now = Date.now(); window.__sidebarCaseFolder = 'folder:' + p.id; store.setState({ sessions: [...s.sessions.filter(item => item.projectId !== p.id || item.pinned), ...Array.from({length: 15}, (_, i) => ({ id: 'page-' + i, path: p.cwd + '/page-' + i + '.jsonl', cwd: p.cwd, projectId: p.id, title: '示例会话 ' + (i + 1), createdAt: now - i, updatedAt: now - i, messageCount: 2 }))] }); })()`
  const visible = `document.querySelectorAll('[data-sidebar-parent="' + CSS.escape(window.__sidebarCaseFolder) + '"][data-session-path]').length`
  const more = `document.querySelector('[data-sidebar-row="' + CSS.escape(window.__sidebarCaseFolder) + ':more"]')`
  await sleep(900)
  await ev(inject)
  await waitFor(`${visible} === 6`)
  check('项目默认只显示 6 条，更多按钮提示下一批 6 条', await ev(`${more}?.textContent.includes('6')`))
  await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 })
  await sleep(350)
  await shot('sidebar-pinned-and-paged')
  await ev(`${more}.click()`)
  await waitFor(`${visible} === 12`)
  check('第一次展开增加 6 条，最后一批提示 3 条', await ev(`${more}?.textContent.includes('3')`))
  await ev(`${more}.click()`)
  await waitFor(`${visible} === 15 && !${more}`)
  check('最后一批展开后隐藏更多按钮', true)
}
