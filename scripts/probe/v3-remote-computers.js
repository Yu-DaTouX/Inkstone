;(async () => {
  const out = []
  const probe = window.__yanProbe
  const { wait, byTestId: q } = probe
  const check = probe.checkLines(out)
  const until = predicate => probe.until(predicate, 6000)
  const fill = (el, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const item = () => q('v3-devices-control-item')
  const host = 'inkstone-probe.invalid'
  try {
    out.push('=== 远程电脑登记与本机备注（仅隔离数据，不连接 SSH）===')
    await until(() => q('v3-sidebar'))
    window.location.hash = '#/settings'
    await wait(200)
    window.__yanStore.getState().openSettings('devices')
    check(await until(() => q('v3-linux-host')), '远程主机输入框已渲染')
    if (!check((await window.yan.remote.computers()).length === 0, '初始无已登记主机')) return out.join('\n')
    fill(q('v3-linux-host'), host)
    await until(() => !q('v3-linux-add').disabled)
    q('v3-linux-add').click()
    check(await until(() => item()?.innerText.includes(host) && !q('v3-computer-rename')?.disabled), '添加 Linux Host')
    check(!q('v3-devices-control-view') && !q('v3-devices-control-ssh'), '未显示配对设备专用操作')
    q('v3-computer-rename').click()
    await until(() => item()?.querySelector('input'))
    const name = item().querySelector('input')
    fill(name, '研发服务器')
    await wait(100)
    name.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    check(await until(() => item()?.innerText.includes('研发服务器')), '回车保存中文备注')
    const targets = await window.yan.remote.sshTargets()
    check(targets.length === 1 && targets[0].nickname === '研发服务器' && targets[0].alias === `ssh:${host}`, '@ 菜单获得备注与稳定别名')
    q('v3-devices-control-remove').click()
    await until(() => q('caps-confirm-accept'))
    q('caps-confirm-accept').click()
    check(await until(() => !item()) && !(await window.yan.remote.sshTargets()).length, '移除后列表与 @ 菜单同步清空')
  } catch (error) {
    out.push(`  ✗ 场景异常：${error?.stack ?? error}`)
  }
  return out.join('\n')
})()
