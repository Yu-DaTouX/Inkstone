// 运行：YAN_TEST_SYNTHETIC_ONLY=1 npm run test:live -- v3-command-surface-race
// 会在桌面上短暂显示一个窗口（隐藏窗口里退场动画常被跳过、动画被节流，退场期用例测不到）；
// 全程用合成数据和桩函数，不调用模型，不需要个人凭据。
;(async () => {
  const out = []
  const probe = window.__yanProbe
  const { wait } = probe
  const check = probe.checkLines(out, true)
  const until = (predicate, timeout = 3000) => probe.until(predicate, timeout, 20)
  const store = window.__yanStore
  const ui = window.__yanUiV3

  // 合成按键：从当前焦点（或指定节点）冒泡到 window，返回值为是否被 preventDefault（全局快捷键命中时都会调）。
  // 每次按键后让出一个任务，和真实按键一样让 React 先处理上一键的状态更新
  const pressOn = async (target, key, mods = {}) => {
    const down = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods })
    target.dispatchEvent(down)
    target.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true, ...mods }))
    await wait(0)
    return down.defaultPrevented
  }
  const focused = () => (document.activeElement && document.activeElement !== document.body ? document.activeElement : document.body)
  const press = (key, mods) => pressOn(focused(), key, mods)
  const surface = (cls) => document.querySelector(`.${cls}`)
  const live = (cls) => {
    const node = surface(cls)
    return !!node && !node.hasAttribute('data-ending-style') && !node.hasAttribute('data-closed') && !node.querySelector('.ui-command__dialog')?.inert
  }
  // 退场期：关闭前记下的那个 Popup 节点仍在文档里、已进入关闭态，且内容已 inert
  const closing = (node) => !!node?.isConnected &&
    (node.hasAttribute('data-ending-style') || node.hasAttribute('data-closed')) &&
    node.querySelector('.ui-command__dialog')?.inert === true
  const inputFocused = () => !!document.activeElement?.matches?.('.cmd-surface input') && !document.activeElement.closest('[inert]')
  const type = (text) => {
    const input = document.querySelector('.cmd-surface:not([data-ending-style]) input')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const selected = () => document.querySelector('.cmd-surface [role="option"][aria-selected="true"]')?.textContent ?? ''
  const gone = (cls) => until(() => !surface(cls), 3000)
  // 入场动画没播完就关，底座会直接卸载、没有退场期；所以先等入场结束
  const entered = (cls) => until(() => live(cls) && !(surface(cls)?.getAnimations?.({ subtree: true }) ?? []).some((a) => a.playState === 'running'), 4000)
  const openPalette = async (query) => {
    await press('k', { ctrlKey: true })
    const ready = await until(() => live('cmd-surface') && inputFocused()) && await entered('cmd-surface')
    if (query) {
      type(query)
      await until(() => selected().includes(query.slice(0, 2)), 2000)
    }
    return ready
  }
  const openSheet = async () => {
    await press('/', { ctrlKey: true })
    return entered('sheet-surface')
  }

  // 第二键必须落在退场期内才有意义：先确认原 Popup 仍连接、处于关闭态且内容 inert 再发；
  // 底座偶尔不播退场直接卸载，就收拾掉这一轮重来，最多 4 次
  const duringExit = async ({ cls, open, close, second, reset }) => {
    for (let attempt = 0; attempt < 4; attempt++) {
      await reset?.()
      if (!(await open())) {
        await gone(cls)
        continue
      }
      const node = surface(cls)
      await close()
      if (!(await until(() => closing(node), 150))) {
        await gone(cls)
        await wait(100)
        continue
      }
      return { exiting: true, attempt, result: await second() }
    }
    return { exiting: false }
  }

  const original = {
    openSettings: store.getState().openSettings,
    compact: store.getState().compact,
    ensureActivated: store.getState().ensureActivated,
    answerUi: store.getState().answerUi,
    uiRequests: store.getState().uiRequests,
    messages: store.getState().messages,
    sessions: store.getState().sessions,
    session: store.getState().session
  }
  let settingsCalls = 0
  let compactCalls = 0
  const deferred = []
  const settleDeferred = () => { while (deferred.length) deferred.shift()({ ok: true }) }
  const restore = () => store.setState(original)

  try {
    out.push('=== 命令面板一类浮层：退场竞态、跨代异步与模态让位（隔离探针）===')
    check(await until(() => document.documentElement.dataset.ui === 'v3' && ui, 10000), 'v3 外壳已挂载')
    ui.getState().navigate({ name: 'chat' })
    await wait(300)
    store.setState({ openSettings: () => { settingsCalls += 1 } })

    out.push('-- 命令面板')
    const palette = { cls: 'cmd-surface' }
    const escEnter = await duringExit({
      ...palette,
      reset: () => { settingsCalls = 0 },
      open: () => openPalette('打开设置'),
      close: () => press('Escape'),
      second: async () => { await press('Enter'); await gone('cmd-surface'); return settingsCalls }
    })
    check(escEnter.exiting && escEnter.result === 0, 'Esc 后立刻 Enter：退场中不执行', JSON.stringify(escEnter))

    const tripleEnter = await duringExit({
      ...palette,
      reset: () => { settingsCalls = 0 },
      open: () => openPalette('打开设置'),
      close: () => press('Enter'),
      second: async () => { await press('Enter'); await press('Enter'); await gone('cmd-surface'); return settingsCalls }
    })
    check(tripleEnter.exiting && tripleEnter.result === 1, '连按三次 Enter 只执行一次', JSON.stringify(tripleEnter))

    const escReopen = await duringExit({
      ...palette,
      reset: () => { settingsCalls = 0 },
      open: () => openPalette('打开设置'),
      close: () => press('Escape'),
      second: async () => {
        const handled = await press('k', { ctrlKey: true })
        const reopened = await until(() => live('cmd-surface') && inputFocused())
        await entered('cmd-surface')
        type('打开设置')
        await until(() => selected().includes('打开'), 2000)
        await press('Enter')
        await gone('cmd-surface')
        return { handled, reopened, calls: settingsCalls }
      }
    })
    check(escReopen.exiting && escReopen.result.handled && escReopen.result.reopened, '退场中 Ctrl+K 重开本面板', JSON.stringify(escReopen))
    check(escReopen.result?.calls === 1, '重开后可正常执行一次', JSON.stringify(escReopen.result))

    const enterReopen = await duringExit({
      ...palette,
      reset: () => { settingsCalls = 0 },
      open: () => openPalette('打开设置'),
      close: () => press('Enter'),
      second: async () => {
        const reopened = await openPalette('打开设置')
        await press('Enter')
        await gone('cmd-surface')
        return { reopened, calls: settingsCalls }
      }
    })
    check(enterReopen.exiting && enterReopen.result.reopened && enterReopen.result.calls === 2, '执行后退场中重开，还能再执行', JSON.stringify(enterReopen))

    out.push('-- 跨代异步（延迟 Promise）')
    const hasSession = await until(() => store.getState().session?.sessionId, 15000)
    if (!hasSession) store.setState({ session: { ...(original.session ?? {}), sessionId: 'probe-race' } })
    store.setState({
      ensureActivated: async () => true,
      compact: () => {
        compactCalls += 1
        return new Promise((resolve) => deferred.push(resolve))
      }
    })
    const startCompact = async () => {
      const ready = await openPalette('压缩')
      await press('Enter')
      return ready && await until(() => compactCalls === 1)
    }
    const staleSuccess = await duringExit({
      ...palette,
      reset: () => { settleDeferred(); compactCalls = 0 },
      open: startCompact,
      close: () => press('Escape'),
      second: async () => {
        const reopened = await openPalette()
        deferred.shift()({ ok: true })
        await wait(500)
        return { reopened, alive: live('cmd-surface') }
      }
    })
    check(staleSuccess.exiting && staleSuccess.result.reopened && staleSuccess.result.alive, '旧一代成功返回不关闭新面板', JSON.stringify(staleSuccess))
    await press('Escape')
    await gone('cmd-surface')

    const staleFailure = await duringExit({
      ...palette,
      reset: () => { settleDeferred(); compactCalls = 0 },
      open: startCompact,
      close: () => press('Escape'),
      second: async () => {
        const reopened = await openPalette('压缩')
        await press('Enter')
        await until(() => compactCalls === 2)
        deferred.shift()({ ok: false, error: '旧一代失败' })
        await wait(400)
        const text = surface('cmd-surface')?.textContent ?? ''
        await press('Enter')
        await wait(200)
        return { reopened, leaked: text.includes('旧一代失败'), calls: compactCalls }
      }
    })
    check(staleFailure.exiting && staleFailure.result.reopened && !staleFailure.result.leaked, '旧一代失败不覆盖新面板的错误区', JSON.stringify(staleFailure))
    check(staleFailure.result?.calls === 2, '旧一代失败不解锁新一代的 busy（再按 Enter 不重复执行）', JSON.stringify(staleFailure.result))
    settleDeferred()
    check(await gone('cmd-surface'), '新一代成功后正常关闭')
    store.setState({ session: original.session, compact: original.compact, ensureActivated: original.ensureActivated })

    out.push('-- 切换模型：面板卸载后再交接')
    const trigger = document.querySelector('[data-testid="composer-v3"] [data-chat-provider-model-picker="true"]')
    if (trigger) {
      let mountedAtClick = null
      const onClick = () => { mountedAtClick = !!surface('cmd-surface') }
      trigger.addEventListener('click', onClick, { once: true })
      check(await openPalette('切换模型'), '命令面板已打开')
      await press('Enter')
      await until(() => mountedAtClick !== null, 3000)
      check(mountedAtClick === false, '点模型按钮时命令面板已卸载')
      check(await until(() => document.querySelector('[data-slot="menu-popup"], .ui-popover, [role="listbox"]'), 2000), '模型选择器打开且未被焦点归还收起')
      await press('Escape')
      await wait(400)
    } else {
      check(false, '找到输入框底栏的模型按钮')
    }

    out.push('-- 搜索侧栏：面板卸载后再交接')
    let paletteAtSearch = null
    const onSearch = () => { paletteAtSearch = !!surface('cmd-surface') }
    window.addEventListener('yan-v3-focus-search', onSearch, { once: true })
    check(await openPalette('搜索侧栏'), '命令面板已打开')
    await press('Enter')
    await until(() => paletteAtSearch !== null, 3000)
    check(paletteAtSearch === false, '发出聚焦搜索时命令面板已卸载', `mounted=${paletteAtSearch}`)
    const searchFocused = await until(() => document.activeElement?.matches?.('aside input') && document.activeElement !== document.body, 2000)
    check(searchFocused, '焦点落在侧栏搜索框且未被焦点归还夺走', document.activeElement?.outerHTML?.slice(0, 120))
    await wait(400)
    check(document.activeElement?.matches?.('aside input'), '400ms 后焦点仍在侧栏搜索框')
    await press('Escape')
    document.activeElement?.blur?.()
    await wait(200)

    out.push('-- 快捷键表')
    const sheet = { cls: 'sheet-surface', open: openSheet, close: () => press('Escape') }
    const sheetSecond = (key, mods) => async () => {
      const handled = await press(key, mods)
      await gone('sheet-surface')
      await wait(100)
      return handled
    }
    ui.getState().navigate({ name: 'artifacts' })
    await until(() => ui.getState().route.name === 'artifacts')
    const escEsc = await duringExit({ ...sheet, second: sheetSecond('Escape') })
    check(escEsc.exiting && ui.getState().route.name === 'artifacts', 'Esc→Esc：第二次 Esc 不穿透到底层返回', JSON.stringify({ ...escEsc, route: ui.getState().route.name }))
    ui.getState().navigate({ name: 'chat' })
    await wait(300)

    const escNew = await duringExit({ ...sheet, second: sheetSecond('n', { ctrlKey: true }) })
    check(escNew.exiting && escNew.result === false, 'Esc→Ctrl+N：退场中不新建会话', JSON.stringify(escNew))

    const escStop = await duringExit({ ...sheet, second: sheetSecond('.', { ctrlKey: true }) })
    check(escStop.exiting && escStop.result === false, 'Esc→Ctrl+.：退场中不触发停止', JSON.stringify(escStop))
    check(await press('.', { ctrlKey: true }), '对照：退场结束后 Ctrl+. 照常由全局处理')

    const sheetReopen = await duringExit({
      ...sheet,
      second: async () => {
        const handled = await press('/', { ctrlKey: true })
        return { handled, reopened: await until(() => live('sheet-surface')) }
      }
    })
    check(sheetReopen.exiting && sheetReopen.result.handled && sheetReopen.result.reopened, '退场中 Ctrl+/ 重开快捷键表', JSON.stringify(sheetReopen))
    await press('Escape')
    await gone('sheet-surface')

    out.push('-- 独立按键监听在模态下让位')
    const answers = []
    store.setState({
      answerUi: async (response) => { answers.push(response); return true },
      uiRequests: [{ id: 'probe-digit', method: 'select', title: '探针：选一个', options: ['甲', '乙'] }]
    })
    if (check(await until(() => document.querySelector('[data-testid="v3-question"]'), 5000), '普通问答卡待选')) {
      // 焦点落在输入框里时数字键本来就不作答，会掩盖让位判断；这时改从浮层本身派发
      const digitTarget = () => {
        const active = focused()
        return active.matches('input, textarea, [contenteditable="true"]') ? active.closest('.sheet-surface') ?? active : active
      }
      check(await openSheet(), '打开快捷键表')
      await pressOn(digitTarget(), '1')
      await wait(100)
      check(answers.length === 0, '快捷键表打开时按 1 不作答', JSON.stringify(answers))
      const digitExit = await duringExit({
        ...sheet,
        second: async () => {
          await pressOn(digitTarget(), '2')
          await gone('sheet-surface')
          await wait(100)
          return answers.length
        }
      })
      check(digitExit.exiting && digitExit.result === 0, '快捷键表退场中按 2 也不作答', JSON.stringify(digitExit))
      document.activeElement?.blur?.()
      await pressOn(document.body, '1')
      check(await until(() => answers.length === 1 && answers[0].value === '甲', 1000), '对照：浮层卸载后按 1 照常作答', JSON.stringify(answers))
    }
    store.setState({ uiRequests: original.uiRequests, answerUi: original.answerUi })
    await wait(300)

    const sessionId = store.getState().session?.sessionId
    store.setState({
      ...(sessionId ? {} : { session: { ...(original.session ?? {}), sessionId: 'probe-widget' } }),
      messages: [
        { id: 'probe-widget-u', role: 'user', text: '探针：画一个小部件', timestamp: Date.now() - 1 },
        { id: 'probe-widget-a', role: 'assistant', text: '```yan-widget\n<div style="padding:24px;font:14px sans-serif">探针小部件</div>\n```', timestamp: Date.now() }
      ]
    })
    const frame = () => document.querySelector('[data-testid="v3-artifact-frame"]')
    const fullscreenButton = () => document.querySelector('[data-testid="v3-visual-widget"] [data-testid="v3-artifact-frame-expand"]')
    if (check(await until(() => fullscreenButton(), 8000), '消息里的小部件已渲染')) {
      fullscreenButton().click()
      check(await until(() => frame()?.dataset.form === 'fullscreen', 2000), '小部件进入全屏')
      const fullEsc = await duringExit({ ...sheet, second: sheetSecond('Escape') })
      check(fullEsc.exiting && frame()?.dataset.form === 'fullscreen', '快捷键表退场中第二次 Esc：底层全屏保持', JSON.stringify({ ...fullEsc, form: frame()?.dataset.form }))
      await press('Escape')
      check(await until(() => frame()?.dataset.form === 'inline', 2000), '对照：浮层卸载后 Esc 照常退出全屏', `form=${frame()?.dataset.form}`)
    }
    store.setState({ messages: original.messages, session: original.session })
    await wait(300)

    out.push('-- 会话菜单：同一行快速重开不继承旧动作')
    const row = () => document.querySelector('[data-sidebar-row]:not([data-sidebar-row^="folder:"])')
    if (!row()) {
      const now = Date.now()
      store.setState({ sessions: [...(original.sessions ?? []), { id: 'probe-menu', path: 'probe-menu.jsonl', cwd: '', title: '探针会话', named: true, createdAt: now, updatedAt: now, messageCount: 2, scope: 'global' }] })
    }
    const menuNode = () => document.querySelector('[data-slot="menu-popup"]')
    const menuItem = (label) => [...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.trim() === label)
    const deleteDialog = () => document.querySelector('[data-testid="v3-session-delete"]')
    const renameInput = () => document.querySelector('[data-sidebar-row] input')
    const settle = async () => { await until(() => !menuNode(), 2000); await wait(500) }
    const openMenu = async () => {
      const target = row()?.querySelector('[class*="t3-thread-row"]') ?? row()
      const rect = target.getBoundingClientRect()
      target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: rect.left + 20, clientY: rect.top + rect.height / 2 }))
      // 和命令面板一样：入场没播完就点菜单项，底座会直接卸载、没有退场期
      return until(() => {
        const node = menuNode()
        return !!node && !node.hasAttribute('data-ending-style') && !node.hasAttribute('data-starting-style') && !!menuItem('删除') &&
          !node.getAnimations({ subtree: true }).some((a) => a.playState === 'running')
      }, 2000)
    }
    // 点菜单项后菜单进入退场；趁原菜单节点还在就重开同一行
    const pickThenReopen = async (label) => {
      const misses = []
      for (let attempt = 0; attempt < 4; attempt++) {
        if (!(await openMenu())) {
          misses.push(`open:${document.querySelectorAll('[data-slot="menu-popup"]').length}:${document.activeElement?.tagName}`)
          await press('Escape')
          await settle()
          continue
        }
        const node = menuNode()
        menuItem(label).click()
        if (await until(() => node.isConnected && (node.hasAttribute('data-ending-style') || node.hasAttribute('data-closed')), 100)) {
          const reopened = await openMenu()
          return { reopened, attempt, sameNode: menuNode() === node, misses }
        }
        misses.push('unmounted')
        await wait(400)
        if (deleteDialog()) { await press('Escape'); await until(() => !deleteDialog(), 2000) }
        if (renameInput()) { await pressOn(renameInput(), 'Escape'); await until(() => !renameInput(), 1000) }
      }
      return { reopened: false, misses }
    }
    if (check(await until(() => row(), 3000), '侧栏有可用的会话行')) {
      const cancel = await pickThenReopen('删除')
      await press('Escape')
      await settle()
      check(cancel.reopened && !deleteDialog() && !renameInput(), '删除后快速重开同一行再 Esc：不弹删除确认', JSON.stringify({ ...cancel, dialog: !!deleteDialog(), rename: !!renameInput() }))

      const toDelete = await pickThenReopen('重命名会话')
      menuItem('删除')?.click()
      await settle()
      const dialogShown = await until(() => deleteDialog(), 1500)
      check(toDelete.reopened && dialogShown && !renameInput(), '改名后快速重开改选删除：只弹删除确认，不进入改名', JSON.stringify({ ...toDelete, dialog: dialogShown, rename: !!renameInput() }))
      if (deleteDialog()) {
        await press('Escape')
        await until(() => !deleteDialog(), 2000)
        await wait(400)
        check(!renameInput(), '取消删除后也不补做旧的改名')
      }

      const toRename = await pickThenReopen('删除')
      menuItem('重命名会话')?.click()
      await settle()
      const renaming = await until(() => renameInput(), 1500)
      check(toRename.reopened && renaming && !deleteDialog(), '删除后快速重开改选改名：只进入改名，不弹删除确认', JSON.stringify({ ...toRename, rename: renaming, dialog: !!deleteDialog() }))
      if (renameInput()) await pressOn(renameInput(), 'Escape')
      await wait(300)
    }
  } catch (error) {
    out.push(`✗ 探针异常：${error?.message ?? String(error)}`)
  } finally {
    restore()
    settleDeferred()
  }
  return out.join('\n')
})()
