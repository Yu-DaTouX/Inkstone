export const meta = { description: '长会话（虚拟列表）运行中滚回底部：视口上方带结果卡的回合不该反复挂上卸下、底部不该每两百毫秒上下抖动；假模型，不调用模型' }
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export default async function run({ cdp, newSession, turn, sleep, check, report, autoApprove, runDir, box }) {
  const ev = (expr) => cdp.evaluate(expr)
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false })
  await autoApprove()
  await newSession(box.projects?.[0] ?? box.project)
  await ev(`window.__yanStore.getState().patchSettings({ theme: 'dark', lang: 'zh-CN', reduceMotion: false, rightPanelOpen: false, promptSuggestions: false })`)
  for (let i = 0; i < 6; i++) await turn('MANYTOOLS 第' + i + '轮', { timeout: 120000 })
  await turn('WRITES 写两个文件', { timeout: 60000 })
  const para = '我会把开关、目录和摘要额度统一到全局，旧记忆会保留，全局启用后再单独选择。'
  const file = join(runDir, 'tools.json')
  writeFileSync(file, JSON.stringify([
    ...Array.from({ length: 20 }, (_, i) => ({ name: 'bash', args: { command: 'echo step ' + i, description: '步骤 ' + i }, ...(i % 3 === 0 ? { text: para + i } : {}) })),
    { name: 'codemode', args: { code: Array.from({ length: 30 }, (_, i) => `await tools.bash({ command: "echo ${i}" })`).join('\n') }, chunkDelay: 200 }
  ]))
  const virtual = await ev('!!document.querySelector(".v3-stream-row--tail")')
  check('长会话进入虚拟列表', virtual)
  const wheel = async (dy, n, gap) => { for (let i = 0; i < n; i++) { await cdp.call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 700, y: 400, deltaX: 0, deltaY: dy }); await sleep(gap) } }
  await turn('TOOLFILE=' + file + ' 开始', { timeout: 120000, during: async () => {
    await ev(`(() => {
      const gen = () => [...document.querySelectorAll('.v3-stream *')].some((e) => e.childElementCount === 0 && /生成参数/.test(e.textContent || ''))
      const f = window.__remount = { mounts: 0, scrolls: 0, flips: 0, last: null, armed: false }
      const box = document.querySelector('.v3-stream')
      box.addEventListener('scroll', () => { if (f.armed) f.scrolls++ }, { passive: true })
      new MutationObserver((list) => { if (!f.armed) return; for (const m of list) for (const n of m.addedNodes) if (n.querySelector && n.querySelector('.v3-result-shell')) f.mounts++ }).observe(box.firstElementChild, { childList: true })
      const tick = () => { if (f.armed && !gen()) f.armed = false; if (f.armed) { const top = box.scrollTop; if (f.last !== null && Math.abs(top - f.last) > 0.5) f.flips++; f.last = top } requestAnimationFrame(tick) }
      window.__remountArm = () => { f.armed = gen(); f.last = null }
      requestAnimationFrame(tick)
    })()`)
    let waited = 0
    while (waited < 20000 && !(await ev('[...document.querySelectorAll(".v3-stream *")].some((e) => e.childElementCount === 0 && /生成参数/.test(e.textContent || ""))'))) { await sleep(100); waited += 100 }
    await sleep(800)
    await wheel(-40, 6, 16)
    await sleep(300)
    await wheel(40, 20, 30)
    await sleep(800)
    await ev('window.__remountArm()')
    await sleep(4000)
    report.remount = await ev('JSON.stringify(window.__remount)')
  } })
  const data = JSON.parse(report.remount)
  check('滚回底部后结果卡回合不反复挂上卸下', data.mounts <= 2, data)
  check('滚回底部后底部滚动位置稳定，不来回跳', data.flips <= 2, data)
}
