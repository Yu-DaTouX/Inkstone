export const meta = { description: '超过 1000 轮的密集大纲：只挂载当前、失败与预览附近刻度，悬停、点击与键盘导航仍覆盖全部轮次，不调用模型' }

const TURNS = 1500
const FAILED = [100, 101, 700, 1400]

export default async function run({ cdp, waitFor, check, report, sleep, shot }) {
  await waitFor('!!window.__yanStore && !!s.session && !!document.querySelector(".v3-stream")', 30000)
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1400, height: 920, deviceScaleFactor: 1, mobile: false })
  await cdp.evaluate(`(() => {
    const now = Date.now();
    const failed = new Set(${JSON.stringify(FAILED)});
    const messages = Array.from({ length: ${TURNS} }, (_, i) => [
      { id: 'pool-user-' + i, role: 'user', text: '第 ' + (i + 1) + ' 轮提问', timestamp: now - (${TURNS} - i) * 2000 },
      { id: 'pool-answer-' + i, role: 'assistant', text: '第 ' + (i + 1) + ' 轮回答', timestamp: now - (${TURNS} - i) * 2000 + 1000, ...(failed.has(i) ? { error: '请求失败' } : {}) }
    ]).flat();
    window.__yanStore.setState(s => ({ messages, session: { ...s.session, isStreaming: false, isAgentRunning: false }, runTail: null }));
  })()`)
  await waitFor(`document.querySelector('[data-testid="v3-outline-rail"] [role="slider"]')?.getAttribute('aria-valuemax') === '${TURNS}'`, 15000)
  await sleep(800)
  const rail = () => cdp.evaluate(`(() => {
    const root = document.querySelector('[data-testid="v3-outline-rail"]');
    const ticks = [...root.querySelectorAll('[data-testid="v3-outline-tick"]')];
    const current = ticks.find(tick => tick.hasAttribute('data-current'));
    return {
      dense: root.hasAttribute('data-dense'),
      count: ticks.length,
      max: root.querySelector('[role="slider"]').getAttribute('aria-valuemax'),
      now: root.querySelector('[role="slider"]').getAttribute('aria-valuenow'),
      current: current?.dataset.index ?? null,
      currentVisible: !!current?.getBoundingClientRect().width,
      failed: ticks.filter(tick => tick.hasAttribute('data-failed')).map(tick => tick.dataset.index),
      near: ticks.filter(tick => tick.hasAttribute('data-near')).map(tick => tick.dataset.index + ':' + tick.dataset.near),
      card: root.querySelector('.v3-rail-card-num')?.textContent ?? '',
      preview: root.hasAttribute('data-preview'),
      dom: document.querySelectorAll('*').length
    };
  })()`)
  const follow = await rail()
  report.follow = follow
  console.log('follow', JSON.stringify(follow))
  check('密集大纲只挂载当前与失败刻度', follow.dense && follow.count <= 1 + FAILED.length, follow)
  check('滑块上限仍是全部轮次', follow.max === String(TURNS), follow.max)
  check('跟随末尾时当前刻度可见', follow.current === String(TURNS - 1) && follow.currentVisible, follow)
  check('相邻失败合并，其余失败各自保留', follow.failed.join() === '100,700,1400', follow.failed)
  await shot('outline-pool-follow')

  const point = await cdp.evaluate(`(() => { const r = document.querySelector('[data-testid="v3-outline-tick"]').parentElement.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
  await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
  await sleep(300)
  const hover = await rail()
  report.hover = hover
  console.log('hover', JSON.stringify(hover))
  const center = hover.near.find(item => item.endsWith(':0'))?.split(':')[0]
  check('悬停中部时预览点附近挂载五个刻度', hover.preview && hover.near.length === 5 && center !== undefined, hover.near)
  check('预览卡序号与悬停刻度一致', center !== undefined && hover.card.startsWith(`${Number(center) + 1} / ${TURNS}`), { card: hover.card, center })
  check('悬停时挂载量仍有上限', hover.count <= 1 + FAILED.length + 5, hover.count)
  await shot('outline-pool-hover')

  await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 })
  await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 })
  await sleep(1800)
  await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 600, y: 450 })
  await sleep(400)
  const jumped = await rail()
  report.jumped = jumped
  const landed = await cdp.evaluate(`(() => {
    const el = document.querySelector('.v3-stream'); const top = el.getBoundingClientRect().top;
    return [...el.querySelectorAll('.v3-msg.user')].map(node => node.dataset.turnId).filter(Boolean);
  })()`)
  check('点击中部后跳到对应轮次', landed.includes(`pool-user-${center}`) && Math.abs(Number(jumped.current) - Number(center)) <= 1, { center, current: jumped.current, landed: landed.slice(0, 4) })
  check('跳转后只挂载新的当前刻度', jumped.count <= 1 + FAILED.length, jumped)

  await cdp.evaluate(`document.querySelector('[data-testid="v3-outline-rail"] [role="slider"]').focus()`)
  const key = async (name) => {
    await cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code: name, windowsVirtualKeyCode: { Home: 36, End: 35, ArrowUp: 38, Escape: 27 }[name] })
    await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: { Home: 36, End: 35, ArrowUp: 38, Escape: 27 }[name] })
    await sleep(150)
    return rail()
  }
  const home = await key('Home')
  check('Home 预览第一轮', home.card.startsWith(`1 / ${TURNS}`) && home.near.includes('0:0') && home.now === '1', home)
  const end = await key('End')
  check('End 预览最后一轮', end.card.startsWith(`${TURNS} / ${TURNS}`) && end.near.includes(`${TURNS - 1}:0`), end)
  const up = await key('ArrowUp')
  check('ArrowUp 预览上一轮', up.card.startsWith(`${TURNS - 1} / ${TURNS}`) && up.near.includes(`${TURNS - 2}:0`), up)
  const closed = await key('Escape')
  check('Escape 关闭预览并卸下附近刻度', !closed.preview && closed.count <= 1 + FAILED.length, closed)
  report.dom = { follow: follow.dom, hover: hover.dom }
}
