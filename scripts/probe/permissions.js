;(async () => {
  const out = [], store = window.__yanStore
  const q = s => document.querySelector(s), qa = s => [...document.querySelectorAll(s)]
  const sleep = ms => new Promise(r => setTimeout(r, ms))
  const ok = (value, label) => out.push('  ' + (value ? '✓' : '✗') + ' ' + label)
  const until = async (fn, tries = 80) => { for (let i = 0; i < tries; i++) { if (fn()) return true; await sleep(100) } return false }
  // 隐藏窗口里 requestAnimationFrame 不走，对话框的初始焦点不会落下
  const painting = () => Promise.race([new Promise(r => requestAnimationFrame(() => r(true))), sleep(1000).then(() => false)])
  const mode = () => store.getState().settings?.permissionMode
  const segmented = value => q('[data-testid="v3-security-mode-' + value + '"]')
  const pressed = el => ['aria-pressed', 'aria-checked'].some(name => el?.getAttribute(name) === 'true')
  const modelTrigger = () => q('[data-chat-provider-model-picker]')
  const accessRow = () => q('.composer-model-menu [data-composer-permissions]')
  const menuOption = value => q('[data-testid="permission-' + value + '"]')
  const confirmButton = () => q('[data-testid="v3-security-all-confirm"]')
  const saved = async () => (await window.yan.getSettings()).permissionMode
  let previous
  try {
    if (!await until(() => store.getState().settings && store.getState().session)) throw new Error('store not ready')
    previous = mode()

    out.push('--- 1. 设置里的权限档位 ---')
    store.getState().closeSettings()
    await store.getState().patchSettings({ permissionMode: 'danger' })
    await until(() => mode() === 'danger')
    store.getState().openSettings('security')
    if (!await until(() => q('[data-testid="v3-security-settings"]') && segmented('danger'))) throw new Error('security settings not mounted')
    ok(pressed(segmented('danger')) && !pressed(segmented('all')) && !pressed(segmented('open')), '设置里三档只标出当前这一档')
    const outsideSwitch = () => q('[data-testid="v3-security-outside"]')
    const outsideOff = () => outsideSwitch()?.getAttribute('data-disabled') === 'true' || outsideSwitch()?.querySelector('input')?.disabled === true

    for (const [next, name] of [['all', '只拦危险操作'], ['open', '全部放开']]) {
      const before = mode()
      segmented(next).click()
      ok(await until(confirmButton), '设置里切到「' + name + '」前弹出确认')
      ok(q('[data-testid="permission-all-confirm"]')?.textContent.includes(name), '确认框写的是「' + name + '」')
      ok(mode() === before, '确认前不切换权限')
      confirmButton().click()
      ok(await until(() => mode() === next), '确认后切到「' + name + '」')
      ok(await saved() === next, '「' + name + '」由正式 IPC 持久化')
      ok(await until(() => !confirmButton()), '确认框随确认关闭')
      ok(await until(outsideOff), '「' + name + '」下「项目外写入」开关被禁用')
    }

    segmented('all').click()
    ok(await until(() => mode() === 'all') && !confirmButton(), '从全部放开收紧到只拦危险操作不需要确认')
    segmented('danger').click()
    ok(await until(() => mode() === 'danger') && !confirmButton(), '切回有疑问就问我立即生效')
    ok(await saved() === 'danger', '切回由正式 IPC 持久化')

    out.push('')
    out.push('--- 2. 输入框的权限入口 ---')
    store.getState().closeSettings()
    await until(() => !q('[data-testid="v3-security-settings"]'))
    if (!await until(modelTrigger)) throw new Error('composer model trigger not mounted')
    const chip = () => q('[data-composer-permission-trigger]')
    ok(!chip(), '默认档不在输入框占位置')
    modelTrigger().click()
    if (!await until(() => accessRow())) throw new Error('model menu access row not mounted')
    ok(accessRow()?.dataset.permissionMode === 'danger', '模型菜单权限行显示当前档位')
    ok(pressed(menuOption('danger')) && !pressed(menuOption('all')) && !pressed(menuOption('open')), '模型菜单三档只选中当前这一档')
    ok(['danger', 'all', 'open'].every(value => menuOption(value).textContent.trim()), '只显示图标的档位也有可读的名字')
    const row = accessRow().getBoundingClientRect()
    ok(['danger', 'all', 'open'].every(value => { const box = menuOption(value).getBoundingClientRect(); return box.width > 0 && box.left >= row.left - 1 && box.right <= row.right + 1 }), '三档都在菜单宽度以内')
    menuOption('open').click()
    ok(await until(confirmButton), '模型菜单切到全部放开前弹出确认')
    ok(mode() === 'danger', '模型菜单确认前不切换')
    if (await painting()) ok(await until(() => document.activeElement?.dataset.testid === 'permission-all-cancel'), '确认框焦点默认在取消')
    else out.push('  · 窗口没有绘制，跳过确认框焦点核对')
    confirmButton().click()
    ok(await until(() => mode() === 'open'), '确认后模型菜单切到全部放开')
    ok(await until(() => !confirmButton()), '模型菜单的确认框随确认关闭')
    ok(await saved() === 'open', '菜单里的切换同样走正式 IPC')
    ok(await until(() => chip()?.dataset.permissionMode === 'open'), '放宽后输入框出现权限按钮，标出当前档位')
    if (!menuOption('danger')) modelTrigger().click()
    ok(await until(() => pressed(menuOption('open'))), '模型菜单标出全部放开')
    menuOption('danger').click()
    ok(await until(() => mode() === 'danger') && !confirmButton(), '模型菜单可直接切回有疑问就问我')
    ok(await saved() === 'danger', '切回同样持久化')
    ok(await until(() => !chip()), '切回默认档后权限按钮收起')
  } catch (error) { ok(false, String(error)) }
  finally {
    const dialog = q('.settings-confirm-overlay')
    if (dialog) document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    if (q('[data-composer-model-menu]')) document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    if (store) {
      try { store.getState().closeSettings() } catch (error) { }
      if (previous) {
        try { await store.getState().patchSettings({ permissionMode: previous }) }
        catch (error) { ok(false, '权限复位失败: ' + String(error)) }
      }
    }
  }
  return out.join('\n')
})()
