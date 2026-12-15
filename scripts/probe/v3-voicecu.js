;(async () => {
  const out = []
  const probe = window.__yanProbe
  const { wait, byTestId: q } = probe
  const check = probe.checkLines(out)
  const note = (label) => out.push(`  · ${label}`)
  const until = (predicate, timeout = 4000) => probe.until(predicate, timeout)
  const store = window.__yanStore

  try {
    out.push('=== v3 语音输入分页 / 电脑操作块（隔离探针）===')
    check(await until(() => document.documentElement.dataset.ui === 'v3' && q('v3-sidebar'), 8000), 'v3 外壳已挂载')
    if (!store || !q('v3-sidebar')) throw new Error('v3 外壳或隔离探针 store 不可用')
    try {
      localStorage.setItem('yan.onboarded', '1')
    } catch {
    }
    const onboarding = document.querySelector('.v3-ob-overlay')
    if (onboarding) {
      onboarding.querySelector('.ui-dialog__close')?.click()
      await until(() => !document.querySelector('.v3-ob-overlay'), 3000)
    }

    // 语音设置只在插件安装后出现；隔离环境默认没装，先装随包的 voice-input
    if (!(await window.yan.voice.available())) {
      const installed = await window.yan.plugins.action('voice-input', 'install').catch((error) => ({ ok: false, error: String(error) }))
      note(`隔离环境安装 voice-input：${JSON.stringify(installed).slice(0, 120)}`)
      check(await until(() => window.yan.voice.available(), 8000), '隔离环境已装上语音插件')
      // 渲染端缓存了「未安装」；插件市场页挂载时会重查并刷新它，与用户在界面上安装后的路径一致
      store.getState().openSettings('market')
      await wait(2500)
    }

    out.push('')
    out.push('--- 1. 语音深链接 ---')
    store.getState().openSettings('voice')
    check(await until(() => !!q('caps-settings'), 4000), '旧 voice 深链接进入能力页')
    check(await until(() => !!q('settings-voice'), 4000), '直接落在「本机工具」分页的本地转写')
    check(q('caps-tab-tools')?.getAttribute('aria-current') === 'page', '本机工具页签处于选中')
    check(await until(() => !!q('voice-state'), 4000), '显示就绪状态行')
    check(await until(() => !!q('voice-binary') && !!q('voice-models'), 4000), '有识别引擎与模型两块')
    check(await until(() => !!document.querySelector('[data-testid^="voice-model-"]'), 6000), '列出候选模型')
    const voiceStatus = await window.yan.voice.status().catch(() => null)
    if (voiceStatus?.transcribeSupported) {
      if (!q('voice-runtime')) q('caps-tools-advanced')?.querySelector('button, summary')?.click()
      check(await until(() => !!q('voice-runtime'), 4000), '转写程序里有 transcribe.cpp 一行')
      check(!!q('voice-model-sensevoice-small') && !!q('voice-model-qwen3-asr-0.6b'), '模型列表含 SenseVoice 与 Qwen3-ASR')
      note(`runtime=${voiceStatus.runtime ? voiceStatus.runtime.version : '未装'} 推荐=${voiceStatus.candidates.filter((c) => c.recommended).map((c) => c.spec.id).join(',')}`)
    } else note('当前平台不支持 transcribe.cpp，跳过新引擎检查')

    out.push('')
    out.push('--- 2. 识别语言（真实写设置，随后还原）---')
    const before = store.getState().settings?.voiceInput?.language ?? 'auto'
    const target = before === 'en' ? 'zh' : 'en'
    note(`当前语言 ${before}，临时切到 ${target}`)
    q(`voice-language-${target}`)?.click()
    check(await until(() => store.getState().settings?.voiceInput?.language === target, 4000), '语言设置已写入并读回')
    const selected = (lang) => {
      const node = q(`voice-language-${lang}`)
      return node?.getAttribute('aria-pressed') === 'true' || node?.getAttribute('aria-checked') === 'true' || node?.hasAttribute('data-selected') === true
    }
    check(await until(() => selected(target) && !selected(before), 4000), '分段控件回显新语言')
    q(`voice-language-${before}`)?.click()
    check(await until(() => (store.getState().settings?.voiceInput?.language ?? 'auto') === before, 4000), '已还原语言设置')

    out.push('')
    out.push('--- 3. 电脑操作块 ---')
    q('caps-tab-tools')?.click()
    const present = await until(() => !!q('cap-computer-use'), 5000)
    if (present) {
      check(true, '本机工具分页里有电脑操作块')
      const sw = q('cap-computer-use-switch')
      check(!!sw, '有开关')
      const status = await window.yan.computerUse.status().catch(() => null)
      note(`宿主返回 supported=${status?.supported} enabled=${status?.enabled}`)
      check(!!status?.supported && !!sw && !sw.hasAttribute('data-disabled') && !sw.querySelector('input')?.disabled, '无需 uv 即可启用电脑操作')
      check(q('cap-computer-use').textContent.includes('Cua Driver'), '电脑操作说明显示 Cua Driver')
    } else {
      const status = await window.yan.computerUse.status().catch(() => null)
      check(status && status.supported === false, `不支持的平台不显示该块（supported=${status?.supported}）`)
    }
    out.push('证据范围：v3 语音页签 / 电脑操作块的 DOM 与只读状态；仅切换并还原识别语言，未下载模型、未安装驱动、未开电脑操作。')
  } catch (error) {
    out.push(`  ✗ 场景异常：${error?.stack ?? error}`)
  }
  return out.join('\n')
})()
