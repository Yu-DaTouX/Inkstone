;(async () => {
  const out = []
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  for (let i = 0; i < 100 && !performance.getEntriesByName('yan:splash-dismiss').length; i++) await sleep(100)
  const marks = performance.getEntriesByType('mark').filter((m) => m.name.startsWith('yan:'))
  out.push('=== 启动标记（ms，自页面导航起点）===')
  for (const m of marks) out.push('  ' + m.name.padEnd(28) + Math.round(m.startTime))
  const t0 = performance.getEntriesByName('yan:bootstrap-start')[0]?.startTime ?? 0
  out.push('=== bootstrap 内各请求完成时刻（自 bootstrap 起点）===')
  for (const m of performance.getEntriesByType('measure').filter((x) => x.name.startsWith('yan:boot:'))) out.push('  ' + m.name.slice(9).padEnd(16) + Math.round(m.duration))
  const nav = performance.getEntriesByType('navigation')[0]
  if (nav) out.push('  DOM 就绪 ' + Math.round(nav.domContentLoadedEventEnd) + ' · load ' + Math.round(nav.loadEventEnd) + ' · bootstrap 起点 ' + Math.round(t0))
  const frame = performance.getEntriesByName('yan:first-frame')[0]?.startTime
  const animStart = performance.getEntriesByName('yan:splash-anim-start')[0]?.startTime
  // 长任务要缓冲区里的历史数据，只有 PerformanceObserver 能牵回启动期
  const long = await new Promise((done) => {
    const seen = []
    try {
      const observer = new PerformanceObserver((list) => seen.push(...list.getEntries()))
      observer.observe({ type: 'longtask', buffered: true })
    } catch {
      done([])
      return
    }
    setTimeout(() => done(seen.filter((e) => e.startTime < 2000)), 100)
  })
  out.push(long.length
    ? '  主线程阻塞：' + long.map((e) => Math.round(e.startTime) + '+' + Math.round(e.duration)).join(' · ')
    : '  主线程阻塞：无超过 50ms 的任务')
  out.push(frame === undefined
    ? '  ? 没有首帧标记'
    : '  首帧 ' + Math.round(frame) + ' · 片头动画起 ' + (animStart === undefined ? '未知' : Math.round(animStart)) + '（差 ' + (animStart === undefined ? '-' : Math.round(animStart - frame)) + 'ms）')
  const at = (name) => performance.getEntriesByName('yan:splash-' + name)[0]?.startTime
  const drawEnd = at('draw-end')
  const fade = at('fade')
  out.push(drawEnd === undefined || fade === undefined
    ? '  ? 片头收笔与淡出时刻不全，无法判断是否播完'
    : drawEnd <= fade + 1
      ? '  ✓ 片头在淡出前收笔（收笔 ' + Math.round(drawEnd) + ' · 淡出 ' + Math.round(fade) + '）'
      : '  ✗ 片头没收笔就淡出（收笔 ' + Math.round(drawEnd) + ' · 淡出 ' + Math.round(fade) + '，截掉 ' + Math.round(drawEnd - fade) + 'ms）')
  out.push(performance.getEntriesByName('yan:splash-dismiss').length ? '  ✓ 启动画面已撤' : '  ✗ 启动画面 10 秒内没撤')
  return out.join('\n')
})()
