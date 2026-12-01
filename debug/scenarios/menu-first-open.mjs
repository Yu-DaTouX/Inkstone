export const meta = { description: '模型菜单首次打开与重开：首帧完整显示、搜索框自动聚焦、Escape 关闭，并记录帧间隔' }

const SAMPLE = `new Promise((resolve) => {
  const gaps = [];
  let firstPaint;
  let last = performance.now();
  const start = last;
  const tick = (now) => {
    gaps.push(Math.round((now - last) * 10) / 10);
    last = now;
    const popup = document.querySelector('.t3-model-popover');
    if (popup && !firstPaint) {
      const style = getComputedStyle(popup);
      firstPaint = { opacity: style.opacity, animation: style.animationName, searchFocused: popup.contains(document.activeElement) && document.activeElement.tagName === 'INPUT' };
    }
    if (now - start < 900) requestAnimationFrame(tick);
    else resolve({ firstPaint, frames: gaps.length, max: Math.max(...gaps), over20: gaps.filter((g) => g > 20).length, over33: gaps.filter((g) => g > 33).length, gaps: gaps.slice(0, 14) });
  };
  document.querySelector('[data-chat-provider-model-picker]').click();
  requestAnimationFrame(tick);
})`

export default async function run({ cdp, sleep, log, report, shot, check, waitFor }) {
  await sleep(2500)
  if (process.env.MENU_NOBLUR) await cdp.evaluate(`(() => { const st = document.createElement('style'); st.textContent = '.dropdown-glass{backdrop-filter:none!important;-webkit-backdrop-filter:none!important}'; document.head.appendChild(st) })()`)
  if (process.env.MENU_WARM) { await cdp.evaluate(`(() => { const d = document.createElement('div'); d.id='warm'; d.style.cssText = 'position:fixed;left:40%;top:40%;width:360px;height:420px;opacity:.01;pointer-events:none;z-index:-1;backdrop-filter:blur(var(--glass-blur)) saturate(var(--glass-saturation));'; document.body.appendChild(d); })()`); await sleep(1500) }
  const first = await cdp.evaluate(SAMPLE)
  await shot('menu-first-open')
  await cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape' })
  await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape' })
  await waitFor(`!document.querySelector('.t3-model-popover')`)
  check('Escape 关闭模型菜单', await cdp.evaluate(`!document.querySelector('.t3-model-popover')`))
  await sleep(350)
  const second = await cdp.evaluate(SAMPLE)
  for (const [name, sample] of [['首次', first], ['再次', second]]) {
    const frame = sample.firstPaint
    check(`${name}打开首帧即完整显示并可搜索`, frame?.opacity === '1' && frame.animation === 'none' && frame.searchFocused, frame)
  }
  report.first = first
  report.second = second
  log('menu-first-open', { first, second })
}
