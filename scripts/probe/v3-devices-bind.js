;(async () => {
  const out = []
  const probe = window.__yanProbe
  const { wait, byTestId: q } = probe
  const check = probe.checkLines(out)
  const until = (predicate, timeout = 5000) => probe.until(predicate, timeout)
  const enableInput = () => q('v3-devices-enable')?.querySelector('input') ?? q('v3-devices-enable')
  const enabled = () => !!enableInput()?.checked
  const badgeText = () => q('v3-devices-running')?.textContent ?? ''
  const idle = () => until(() => !!enableInput() && !enableInput().disabled && !q('v3-devices-enable')?.hasAttribute('data-disabled'), 8000)
  const press = async (testId) => {
    await idle()
    const node = q(testId)
    node?.click()
    return !!node
  }
  // 监听地址是下拉框：先打开再点选项
  const chooseBind = async (mode) => {
    await idle()
    const trigger = q('v3-devices-bind-mode')
    trigger?.focus()
    trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    if (!(await until(() => q(`v3-devices-bind-${mode}`), 2000))) return false
    q(`v3-devices-bind-${mode}`).click()
    return until(() => q('v3-devices-bind')?.dataset.mode === mode, 3000)
  }
  const toggleEnable = async () => {
    await idle()
    enableInput()?.click()
  }

  try {
    out.push('=== 设备与同步：开关回显、监听地址、二维码（隔离探针）===')
    check(await until(() => document.documentElement.dataset.ui === 'v3' && q('v3-sidebar'), 8000), 'v3 外壳已挂载')
    window.location.hash = '#/settings'
    await wait(200)
    window.__yanStore.getState().openSettings('devices')
    check(await until(() => q('v3-devices-settings') && q('v3-devices-bind'), 8000), '设备分区与监听地址行已渲染')
    check(!enabled(), '初始开关为关')
    check(q('v3-devices-bind')?.dataset.mode === 'tailscale', '默认监听 Tailscale')

    await toggleEnable()
    check(await until(enabled, 5000), '点开关后开关回显为开')
    const tailscaleUp = await until(() => /100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(badgeText()), 4000)
    if (tailscaleUp) {
      out.push('  · 本机 Tailscale 在线，跳过「找不到 Tailscale」报错检查')
    } else {
      check(await until(() => q('v3-devices-start-error'), 6000), `Tailscale 不在线时显示开启失败原因（${q('v3-devices-start-error')?.textContent?.trim() ?? '无'}）`)
    }

    check(await chooseBind('loopback'), '监听地址改为仅本机')
    check(await until(() => badgeText().includes('127.0.0.1'), 8000), `改为仅本机后运行在 127.0.0.1（徽标=${badgeText()}）`)
    check(!q('v3-devices-start-error'), '运行后不再显示失败原因')
    check(await until(() => /手机和其他电脑连不上|cannot connect/.test(q('v3-devices-settings')?.innerText ?? ''), 3000), '仅本机时提示别的设备连不上')

    check(await chooseBind('lan'), '监听地址改为局域网')
    const lanUp = await until(() => /(^|\D)(10|172|192)\.\d+\.\d+\.\d+:/.test(badgeText()), 8000)
    check(lanUp, `改为局域网后监听局域网地址（徽标=${badgeText()}）`)
    if (lanUp) {
      await press('v3-devices-pair')
      check(await until(() => q('v3-devices-pairing-qr'), 6000) && !q('v3-devices-pairing-qr')?.querySelector('.ui-qr') && !/\d/.test(q('v3-devices-pairing-code')?.textContent ?? ''), '生成配对码后二维码和配对码默认打马赛克')
      q('v3-devices-pairing-qr')?.click()
      q('v3-devices-pairing-code')?.querySelector('button')?.click()
      check(await until(() => q('v3-devices-pairing-qr')?.querySelector('.ui-qr svg'), 3000), '点击后显示二维码')
      check(await until(() => /^\d{6}$/.test(q('v3-devices-pairing-code')?.querySelector('[data-private-value]')?.textContent ?? ''), 3000), '点击后显示 6 位配对码')
      q('v3-devices-pairing')?.scrollIntoView({ block: 'center' })
      await wait(4500)
      const cancel = [...(q('v3-devices-pairing')?.querySelectorAll('button') ?? [])].find((b) => /取消|Cancel/.test(b.textContent ?? ''))
      cancel?.click()
      check(await until(() => !q('v3-devices-pairing'), 4000), '取消配对后回到生成按钮')
    }

    await toggleEnable()
    check(await until(() => !enabled(), 5000), '再点开关后回显为关')
    check(await until(() => !/:\d+/.test(badgeText()), 6000), `关闭后服务停止（徽标=${badgeText()}）`)
    check(document.documentElement.scrollWidth <= window.innerWidth + 1, '页面没有横向溢出')
    out.push('证据范围：隔离数据目录、真实主进程接入服务（本机/局域网短暂监听、无已配对设备）；未验真实手机扫码与 Radmin VPN 网卡。')
  } catch (error) {
    out.push(`  ✗ 场景异常：${error?.stack ?? error}`)
  }
  return out.join('\n')
})()
