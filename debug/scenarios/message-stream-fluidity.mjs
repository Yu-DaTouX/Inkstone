export const meta = { description: '合成消息流：尾部增量时历史回合渲染、滚动锚点、上翻不抢读、宽度变化与最终文本，不调用模型' }

export default async function run({ cdp, waitFor, check, report, sleep, shot }) {
  await cdp.call('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__streamProbe = null;
    window.__streamResizeWarnings = [];
    window.addEventListener('error', event => {
      if (event.message.includes('ResizeObserver')) window.__streamResizeWarnings.push(event.message);
    });
    const originalRect = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function(...args) {
      if (window.__streamProbe && this.matches('.v3-msg[data-turn-id]')) window.__streamProbe.rowReads++;
      return originalRect.apply(this, args);
    };
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true, inject() { return 1 }, onCommitFiberUnmount() {},
      onCommitFiberRoot(id, root) {
        if (!window.__streamProbe) return;
        const walk = fiber => {
          if (!fiber) return;
          if (fiber.flags & 1) {
            // Production builds minify function names. Only TurnView receives
            // both the branch pager and tool target (not its role children).
            const props = fiber.memoizedProps;
            if (typeof fiber.type === 'function' && props?.turn?.id && 'branchPager' in props && 'toolTarget' in props) {
              const id = props.turn.id;
              window.__streamProbe.turns[id] = (window.__streamProbe.turns[id] || 0) + 1;
            }
          }
          if (fiber.child !== fiber.alternate?.child) walk(fiber.child);
          walk(fiber.sibling);
        };
        walk(root.current);
      }
    };
  ` })
  await cdp.call('Page.reload')
  await sleep(500)
  await waitFor('!!window.__yanStore && !!s.session && !!document.querySelector(".v3-stream")', 30000)
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1400, height: 920, deviceScaleFactor: 1, mobile: false })
  await cdp.evaluate(`(() => {
    const now = Date.now();
    window.__streamProbe = { turns: {}, rowReads: 0 };
    window.__streamHistory = Array.from({ length: 32 }, (_, i) => [
      { id: 'stream-user-' + i, role: 'user', text: '消息流检查第 ' + i + ' 轮', timestamp: now - (64 - i * 2) * 1000 },
      { id: 'stream-answer-' + i, role: 'assistant', text: '### 检查结果 ' + i + '\\n\\n' + '历史正文应保持稳定，不随新输出反复渲染。'.repeat(8), timestamp: now - (63 - i * 2) * 1000 }
    ]).flat();
    window.__streamExpected = '## 流式回答\\n\\n';
    window.__yanStore.setState(s => ({
      messages: [...window.__streamHistory, { id: 'stream-live-user', role: 'user', text: '继续输出', timestamp: now }, { id: 'stream-live', role: 'assistant', text: window.__streamExpected, timestamp: now + 1 }],
      session: { ...s.session, isStreaming: true, isAgentRunning: true }, runTail: null,
      settings: { ...s.settings, workspaceTiles: false }
    }));
  })()`)
  await sleep(1100)
  check('渲染探针能同时观察历史回答和尾部', await cdp.evaluate(`window.__streamProbe.turns['stream-answer-31'] > 0 && window.__streamProbe.turns['stream-live'] > 0`))
  await cdp.call('Performance.enable')
  const metrics = async () => Object.fromEntries((await cdp.call('Performance.getMetrics')).result.metrics.map(m => [m.name, m.value]))
  const measure = async (name, action) => {
    await cdp.evaluate(`window.__streamProbe = { turns: {}, rowReads: 0 }`)
    const before = await metrics()
    await action()
    await sleep(120)
    const after = await metrics()
    const result = await cdp.evaluate(`(() => { const result = window.__streamProbe; window.__streamProbe = null; return result })()`)
    for (const key of ['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration', 'LayoutCount']) result[key] = (after[key] - before[key]) * (key.endsWith('Duration') ? 1000 : 1)
    result.historyRenders = Object.entries(result.turns).filter(([id]) => id.startsWith('stream-answer-') || id.startsWith('virtual-answer-')).reduce((sum, [, count]) => sum + count, 0)
    report.timings[name] = result
    console.log(name, JSON.stringify({ historyRenders: result.historyRenders, liveRenders: result.turns['stream-live'] ?? 0, rowReads: result.rowReads, scriptMs: result.ScriptDuration }))
    return result
  }
  const append = (i) => cdp.evaluate(`(() => {
    window.__streamExpected += '第 ${i} 段输出，保持中文和 emoji 🖋️ 完整。\\n\\n';
    window.__yanStore.setState(s => ({ messages: [...s.messages.slice(0, -1), { ...s.messages.at(-1), text: window.__streamExpected }] }));
  })()`)
  const streaming = await measure('streamAtBottom', async () => {
    for (let i = 0; i < 30; i++) { await append(i); await sleep(30) }
  })
  check('尾部增量确实进入消息流渲染', (streaming.turns['stream-live'] ?? 0) >= 20)
  check('尾部增量不再触发未变化的历史回答重渲染', streaming.historyRenders === 0, streaming.historyRenders)
  const bottom = () => cdp.evaluate(`(() => { const el = document.querySelector('.v3-stream'); return el.scrollHeight - el.clientHeight - el.scrollTop })()`)
  const settle = async (last, limitMs = 4000) => {
    const start = Date.now()
    let previous = null
    let still = 0
    while (Date.now() - start < limitMs) {
      const gap = await bottom()
      const shown = await cdp.evaluate(`!!document.querySelector('[data-turn-id="stream-live"]')?.textContent.includes(${JSON.stringify(last)})`)
      still = shown && previous !== null && Math.abs(gap - previous) < 0.01 ? still + 1 : 0
      if (still >= 3) return Date.now() - start
      previous = gap
      await sleep(50)
    }
    return null
  }
  report.timings.streamSettleMs = await settle('第 29 段输出')
  check('流式输出在 2.5 秒内收住', report.timings.streamSettleMs !== null && report.timings.streamSettleMs <= 2500, report.timings.streamSettleMs)
  check('流式输出时保持贴底', (await bottom()) <= 2, await bottom())
  await sleep(350)
  await append(30)
  const resumed = await settle('第 30 段输出')
  check('流式暂停后重新出字，不依赖结束信号', resumed !== null && await cdp.evaluate('window.__yanStore.getState().session.isStreaming'), resumed)
  await cdp.evaluate(`(() => {
    const el = document.querySelector('.v3-stream');
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: -600, bubbles: true }));
    el.scrollTop = Math.round(el.scrollHeight * 0.35);
  })()`)
  await sleep(250)
  const anchor = await cdp.evaluate(`(() => {
    const box = document.querySelector('.v3-stream'); const base = box.getBoundingClientRect().top;
    const row = [...box.querySelectorAll('.v3-msg[data-turn-id]')].find(el => el.getBoundingClientRect().bottom > base);
    return { id: row.dataset.turnId, y: row.getBoundingClientRect().top - base };
  })()`)
  await measure('streamWhileReading', async () => {
    for (let i = 31; i < 45; i++) { await append(i); await sleep(30) }
  })
  const shift = await cdp.evaluate(`(() => {
    const box = document.querySelector('.v3-stream'); const row = box.querySelector('[data-turn-id="${anchor.id}"]');
    return row ? row.getBoundingClientRect().top - box.getBoundingClientRect().top - ${anchor.y} : null;
  })()`)
  check('上翻阅读时新输出不抢回底部', shift !== null && Math.abs(shift) <= 2, shift)
  await measure('readingScroll', async () => {
    for (let i = 0; i < 20; i++) {
      await cdp.evaluate(`(() => { const el = document.querySelector('.v3-stream'); el.scrollTop += ${i < 10 ? 35 : -35} })()`)
      await sleep(20)
    }
  })
  await cdp.evaluate(`window.__yanStore.setState(s => ({ session: { ...s.session, isStreaming: false, isAgentRunning: false } }))`)
  await sleep(650)
  check('流式结束后权威文本完整', await cdp.evaluate(`window.__yanStore.getState().messages.at(-1).text === window.__streamExpected`))
  await cdp.evaluate(`document.querySelector('[data-testid="v3-jump"]')?.click()`)
  await sleep(1000)
  check('回到最新后贴底', (await bottom()) <= 2, await bottom())
  check('最终文本和 emoji 已完整显示', await cdp.evaluate(`(() => { const text = document.querySelector('[data-turn-id="stream-live"]').textContent; return text.includes('第 44 段输出') && text.includes('🖋️') })()`))
  await shot('message-stream-final')
  const rounds = process.env.YAN_STREAM_STRESS === '1' ? 640 : 120
  const chunks = process.env.YAN_STREAM_STRESS === '1' ? 75 : 15
  await cdp.evaluate(`(() => {
    const now = Date.now();
    const history = Array.from({ length: ${rounds} }, (_, i) => [
      { id: 'virtual-user-' + i, role: 'user', text: '长历史第 ' + i + ' 轮', timestamp: now - (240 - i * 2) * 1000 },
      { id: 'virtual-answer-' + i, role: 'assistant', text: '历史内容和工具结果必须保持稳定。'.repeat(10), timestamp: now - (239 - i * 2) * 1000 }
    ]).flat();
    window.__streamExpected = '## 虚拟列表输出\\n\\n';
    window.__yanStore.setState(s => ({ messages: [...history, { id: 'stream-live-user', role: 'user', text: '继续长历史', timestamp: now }, { id: 'stream-live', role: 'assistant', text: window.__streamExpected, timestamp: now + 1 }], session: { ...s.session, isStreaming: true, isAgentRunning: true } }));
  })()`)
  await sleep(900)
  check('长历史启用虚拟列表且尾部可见', await cdp.evaluate(`!document.querySelector('.v3-stream-inner') && document.querySelectorAll('.v3-msg[data-turn-id]').length < ${rounds * 2 + 2} && !!document.querySelector('[data-turn-id="stream-live"]')`))
  if (rounds === 640) {
    const rail = await cdp.evaluate(`(() => {
      const root = document.querySelector('[data-testid="v3-outline-rail"][data-dense]');
      const ticks = [...(root?.querySelectorAll('[data-testid="v3-outline-tick"]') ?? [])];
      const current = ticks.find(tick => tick.hasAttribute('data-current'));
      return { count: ticks.length, max: root?.querySelector('[role="slider"]')?.getAttribute('aria-valuemax'), hidden: ticks.filter(tick => getComputedStyle(tick).display === 'none').length, currentVisible: !!current?.getBoundingClientRect().width };
    })()`)
    check('密集小地图跳过无状态刻度的绘制，保留导航索引与当前刻度', rail.count === rounds + 1 && rail.max === String(rail.count) && rail.hidden >= rounds - 4 && rail.currentVisible, rail)
  }
  await measure('virtualStream', async () => {
    for (let i = 0; i < chunks; i++) { await append(i); await sleep(chunks === 75 ? 8 : 30) }
  })
  report.timings.virtualSettleMs = await settle(`第 ${chunks - 1} 段输出`)
  check('虚拟列表流式输出在 2.5 秒内收住', report.timings.virtualSettleMs !== null && report.timings.virtualSettleMs <= 2500, report.timings.virtualSettleMs)
  check('虚拟列表流式输出保持贴底', (await bottom()) <= 2, await bottom())
  await cdp.evaluate(`(() => {
    window.__virtualResizeGaps = [];
    const tick = () => {
      const el = document.querySelector('.v3-stream');
      window.__virtualResizeGaps.push(Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop));
      window.__virtualResizeFrame = requestAnimationFrame(tick);
    };
    window.__virtualResizeFrame = requestAnimationFrame(tick);
  })()`)
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1040, height: 920, deviceScaleFactor: 1, mobile: false })
  await sleep(650)
  report.timings.virtualResize = await cdp.evaluate(`(() => { cancelAnimationFrame(window.__virtualResizeFrame); return { maxGapPx: Math.max(0, ...window.__virtualResizeGaps), frames: window.__virtualResizeGaps.length } })()`)
  console.log('virtualResize', JSON.stringify(report.timings.virtualResize))
  check('虚拟列表变窄时逐帧离底不超过 2px', report.timings.virtualResize.maxGapPx <= 2, report.timings.virtualResize)
  check('虚拟列表宽度变化后仍贴底', (await bottom()) <= 2, await bottom())
  await cdp.evaluate(`(() => { const el = document.querySelector('.v3-stream'); el.dispatchEvent(new WheelEvent('wheel', { deltaY: -500, bubbles: true })); el.scrollTop = Math.round(el.scrollHeight * 0.4) })()`)
  await sleep(350)
  const virtualAnchor = await cdp.evaluate(`(() => {
    const box = document.querySelector('.v3-stream'); const base = box.getBoundingClientRect().top;
    const row = [...box.querySelectorAll('.v3-msg[data-turn-id]')].find(el => el.getBoundingClientRect().bottom > base);
    return { id: row.dataset.turnId, y: row.getBoundingClientRect().top - base };
  })()`)
  for (let i = chunks; i < chunks + 5; i++) { await append(i); await sleep(30) }
  await sleep(300)
  const virtualShift = await cdp.evaluate(`(() => {
    const box = document.querySelector('.v3-stream'); const row = box.querySelector('[data-turn-id="${virtualAnchor.id}"]');
    return row ? row.getBoundingClientRect().top - box.getBoundingClientRect().top - ${virtualAnchor.y} : null;
  })()`)
  check('虚拟列表上翻阅读时尾部增量不抢读', virtualShift !== null && Math.abs(virtualShift) <= 2, virtualShift)
  await cdp.evaluate(`window.__yanStore.setState(s => ({ session: { ...s.session, isStreaming: false, isAgentRunning: false } }))`)
  await sleep(300)
  await cdp.evaluate(`document.querySelector('[data-testid="v3-jump"]')?.click()`)
  await sleep(1100)
  check('虚拟列表回到最新后尾部完整可见', (await bottom()) <= 2 && await cdp.evaluate(`document.querySelector('[data-turn-id="stream-live"]')?.textContent.includes('第 ${chunks + 4} 段输出')`), await bottom())
  await shot('message-stream-virtual-final')
  if (rounds === 640) {
    const rail = '[data-testid="v3-outline-rail"]'
    const tickMotion = await cdp.evaluate(`(() => {
      const tick = document.querySelector('${rail} [data-current]');
      return ['', '::before', '::after'].map(part => getComputedStyle(tick, part || null).transitionDuration);
    })()`)
    check('小地图保留刻度伸缩，但不同时过渡伪元素', tickMotion[0] !== '0s' && tickMotion.slice(1).every(duration => duration === '0s'), tickMotion)
    const point = await cdp.evaluate(`(() => {
      const r = document.querySelector('.v3-rail-ticks').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: Math.floor(r.top + r.height / 2) + 0.875 };
    })()`)
    await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
    await waitFor(`!!document.querySelector('${rail} [data-near="0"]')`, 5000)
    const preview = await cdp.evaluate(`Number(document.querySelector('${rail} [data-near="0"]').dataset.index)`)
    const clickRail = async () => {
      await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point })
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point })
      await sleep(1300)
    }
    const landing = index => cdp.evaluate(`(() => {
      const stream = document.querySelector('.v3-stream');
      const row = stream.querySelector('[data-turn-id="virtual-user-${index}"]');
      const offset = row ? row.getBoundingClientRect().top - stream.getBoundingClientRect().top : null;
      return { index: document.querySelector('${rail} [data-current]')?.dataset.index, offset };
    })()`)
    const nearTop = ({ offset }) => offset !== null && offset >= 0 && offset <= 40
    await clickRail()
    const landed = await landing(preview)
    check('密集小地图点击落在对应的悬停回合', landed.index === String(preview) && nearTop(landed), { preview, ...landed })
    for (let i = 0; i < 5; i++) {
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseWheel', deltaX: 0, deltaY: 120, ...point })
      await sleep(80)
    }
    const selected = preview + 5
    await waitFor(`document.querySelector('${rail} [data-near="0"]')?.dataset.index === '${selected}'`, 5000)
    await clickRail()
    const wheelLanding = await landing(selected)
    check('密集小地图点击优先跳到滚轮选中的回合', nearTop(wheelLanding), { selected, ...wheelLanding })
    await cdp.evaluate(`document.querySelector('[data-testid="v3-jump"]').click()`)
    await sleep(650)
    await cdp.evaluate(`window.__yanStore.setState(s => ({ messages: [...s.messages.slice(0, -1), { ...s.messages.at(-1), text: '短尾部。' }] }))`)
    await waitFor(`document.querySelector('[data-turn-id="stream-live"] .v3-prose')?.textContent === '短尾部。'`, 5000)
    await cdp.evaluate(`(() => {
      const stream = document.querySelector('.v3-stream');
      stream.dispatchEvent(new WheelEvent('wheel', { deltaY: -500, bubbles: true }));
      stream.scrollTop = Math.round(stream.scrollHeight * 0.6);
    })()`)
    await waitFor(`!!document.querySelector('[data-testid="v3-jump"]')`, 5000)
    await cdp.evaluate(`(() => {
      const stream = document.querySelector('.v3-stream');
      const start = stream.scrollTop;
      const stats = window.__bottomLanding = { samples: 0, maxTopGap: 0, frame: 0 };
      const tick = () => {
        const remaining = stream.scrollHeight - stream.clientHeight - stream.scrollTop;
        if (stream.scrollTop - start > stream.clientHeight && remaining > 1 && remaining <= stream.clientHeight * 0.6) {
          const view = stream.getBoundingClientRect();
          const first = [...stream.querySelectorAll('.v3-msg')].find(row => row.getBoundingClientRect().bottom > view.top);
          stats.samples++;
          stats.maxTopGap = Math.max(stats.maxTopGap, first ? first.getBoundingClientRect().top - view.top : view.height);
        }
        stats.frame = requestAnimationFrame(tick);
      };
      stats.frame = requestAnimationFrame(tick);
      document.querySelector('[data-testid="v3-jump"]').click();
    })()`)
    await sleep(1100)
    const bottomLanding = await cdp.evaluate(`(() => {
      const { samples, maxTopGap, frame } = window.__bottomLanding;
      cancelAnimationFrame(frame);
      return { samples, maxTopGap };
    })()`)
    check('远距离回到最新的减速段顶部有真实消息', bottomLanding.samples >= 3 && bottomLanding.maxTopGap <= 48, bottomLanding)
    check('短尾部的远距离跳转仍停在底部', (await bottom()) <= 2, await bottom())
    const slider = `document.querySelector('${rail} [role="slider"]')`
    const press = async (key, windowsVirtualKeyCode) => {
      await cdp.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode })
      await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode })
    }
    await cdp.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    try {
      await cdp.evaluate(`${slider}.focus({ preventScroll: true })`)
      await press('Home', 36)
      await waitFor(`${slider}.getAttribute('aria-valuenow') === '1'`, 5000)
      await press('PageDown', 34)
      await waitFor(`Number(${slider}.getAttribute('aria-valuenow')) > 1`, 5000)
      const target = await cdp.evaluate(`Number(${slider}.getAttribute('aria-valuenow')) - 1`)
      await press('Enter', 13)
      const reached = await waitFor(`(() => {
        const stream = document.querySelector('.v3-stream');
        const row = stream.querySelector('[data-turn-id="virtual-user-${target}"]');
        const offset = row ? row.getBoundingClientRect().top - stream.getBoundingClientRect().top : null;
        return offset !== null && offset >= 0 && offset <= 40;
      })()`, 5000).then(() => true, () => false)
      check('减少动效时键盘确认跳到选中的回合并保留焦点', reached && await cdp.evaluate(`document.activeElement === ${slider}`), { target, ...await landing(target) })
      const reading = `(() => {
        const stream = document.querySelector('.v3-stream');
        const box = stream.getBoundingClientRect();
        const line = box.top + Math.min(box.height / 4, 120);
        const rows = [...stream.querySelectorAll('.v3-msg[data-turn-id^="virtual-user-"]')];
        const row = rows.findLast(row => row.getBoundingClientRect().top <= line);
        return {
          expected: row?.dataset.turnId.slice('virtual-user-'.length),
          index: document.querySelector('${rail} [data-current]')?.dataset.index
        };
      })()`
      const synced = await waitFor(`(() => {
        const { expected, index } = ${reading};
        return expected !== undefined && index === expected;
      })()`, 5000).then(() => true, () => false)
      check('减少动效跳转后阅读刻度跟上视口', reached && synced, await cdp.evaluate(reading))
    } finally {
      await cdp.call('Emulation.setEmulatedMedia', { features: [] })
    }
  }
  report.resizeWarnings = await cdp.evaluate('window.__streamResizeWarnings')
  check('ResizeObserver 无循环告警', report.resizeWarnings.length === 0, report.resizeWarnings.length)
}
