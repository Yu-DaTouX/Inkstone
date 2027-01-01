import '../../src/renderer/src/design/index.css'
import { createRoot } from 'react-dom/client'
import { I18nProvider } from '../../src/renderer/src/i18n'
import { SessionView } from '../../src/renderer/src/features/session/SessionView'
import { SCROLL_INTENT_EVENT } from '../../src/renderer/src/features/session/scroll-follow'
import { syncFrictionRecorder } from '../../src/renderer/src/features/friction/recorder'
import { useStore } from '../../src/renderer/src/state/store'
import { locateMessageInView } from '../../src/renderer/src/state/message-locator'

window.yan = { friction: { capture: async () => ({ ok: true }) } }
syncFrictionRecorder(true)
const root = createRoot(document.querySelector('#root'))
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const frame = () => new Promise(requestAnimationFrame)
const messages = []
for (let i = 0; i < 40; i++) {
  const rich = i % 8 === 1
  messages.push({ id: `u${i}`, role: 'user', text: `示例 ${i + 1}` })
  if (rich) {
    const fileDiff = { path: 'sample.ts', before: {}, after: {}, added: 2, removed: 1, patch: '-a\n+b\n+c', status: 'modified' }
    const toolCalls = ['read', 'read', 'edit'].map((name, k) => ({
      id: `${i}-${k}`, name, args: { path: fileDiff.path }, status: 'ok', output: 'ok', details: k === 2 ? { fileDiff } : undefined
    }))
    messages.push({ id: `t${i}`, role: 'assistant', text: '', thinking: '核对记录。', toolCalls })
  }
  const table = '| 编号 | 计数 |\n|---|---|\n' + Array.from({ length: 20 }, (_, k) => `|${k}|${k * 3}|\n`).join('')
  const code = '```js\n' + 'const total = 12;\n'.repeat(30) + '```'
  messages.push({ id: `a${i}`, role: 'assistant', text: rich ? `${table}\n${code}\n\n示例。` : '测试段落。'.repeat(13) + '\n\n' })
}

const shifts = []
new PerformanceObserver(list => {
  for (const e of list.getEntries()) shifts.push({ at: e.startTime, value: e.value })
}).observe({ type: 'layout-shift' })

async function show(sessionId) {
  useStore.setState({ session: { sessionId }, messages, refreshCheckpoints: async () => {} })
  root.render(<I18nProvider><SessionView key={sessionId} /></I18nProvider>)
  await pause(1000)
  return document.querySelector('.v3-stream')
}

function visible(box) {
  const { top, bottom } = box.getBoundingClientRect()
  const rows = new Map()
  for (const el of box.querySelectorAll('.v3-stream-row[data-row]')) {
    const r = el.getBoundingClientRect()
    if (r.bottom > top && r.top < bottom && el.parentElement.style.visibility !== 'hidden') rows.set(el.dataset.row, r.top - top)
  }
  return rows
}

// 只记本次同步写入实际走过的距离（含缩放量化），不把下一帧读到的列表补偿算成输入。
function move(box, pixels) {
  box.dispatchEvent(new Event(SCROLL_INTENT_EVENT, { bubbles: true }))
  const start = box.scrollTop
  box.scrollTop -= pixels
  return box.scrollTop - start
}

const speeds = { slow: [16], wheel: [8, 36, 64, 82, 70, 48, 26, 11], fast: [620] }
window.measureScroll = async speed => {
  const box = await show(speed)
  const steps = speeds[speed]
  if (!box.querySelector('.v3-stream-row--tail') || box.scrollHeight - box.clientHeight - box.scrollTop > 2) throw Error('未从底部开始')
  const frames = []
  let prev = visible(box), last = await frame(), input = 0, travel = 0, settle = 0
  shifts.length = 0
  for (let i = 0; i < 1000; i++) {
    const time = await frame()
    const rows = visible(box)
    const errors = [...rows].filter(([id]) => prev.has(id)).map(([id, y]) => [id, y - prev.get(id) + input])
    frames.push({ time, dt: time - last, input, top: box.scrollTop, height: box.scrollHeight, mounted: box.firstElementChild.childElementCount, rows: [...rows], errors })
    prev = rows
    last = time
    if (travel >= 10500 || box.scrollTop <= 0) {
      if (++settle > 12) break
      input = 0
    } else {
      input = move(box, steps[i % steps.length])
      travel -= input
    }
  }
  const dt = frames.map(f => f.dt).sort((a, b) => a - b)
  const summary = {
    speed, travel, frames: frames.length, missed: frames.filter(f => !f.errors.length).length,
    maxError: Math.max(...frames.flatMap(f => f.errors.map(([, d]) => Math.abs(d)))),
    peakRows: Math.max(...frames.map(f => f.mounted)), peakShift: Math.max(0, ...shifts.map(s => s.value)),
    meanMs: dt.reduce((a, b) => a + b) / dt.length, p95Ms: dt[Math.floor(dt.length * .95)]
  }
  return { summary, frames, shifts }
}

window.checkSession = async () => {
  let box = await show('follow')
  const gap = () => box.scrollHeight - box.clientHeight - box.scrollTop
  const output = async count => {
    const last = { ...messages.at(-1), text: '输出段落。\n\n'.repeat(count) }
    useStore.setState({ session: { sessionId: 'follow', isStreaming: true }, messages: [...messages.slice(0, -1), last] })
    await pause(count === 22 ? 3300 : 1200)
  }
  const before = box.scrollHeight
  await output(22)
  const follows = box.scrollHeight > before && Math.abs(gap()) <= 2
  for (let i = 0; i < 20; i++) { move(box, 100); await frame() }
  await pause(500)
  const [id, y] = [...visible(box)][0]
  await output(40)
  const detached = gap() > 1000 && Math.abs(visible(box).get(id) - y) <= 2
  await show('other')
  box = await show('follow')
  const restored = Math.abs(visible(box).get(id) - y) <= 2
  const located = await locateMessageInView('u9')
  await pause(600)
  const atTarget = located && visible(box).has('18')
  const rich = box.querySelector('[data-row="19"]')
  const content = ['.v3-process', 'table', 'pre', '.v3-chg'].every(s => rich?.querySelector(s))
  const toggle = rich?.querySelector('[data-testid="v3-turn-fold-toggle"]')
  toggle?.click()
  await pause(450)
  const expanded = !!rich?.querySelector('.v3-fold-body')
  toggle?.click()
  await pause(450)
  const folded = expanded && !rich?.querySelector('.v3-fold-body')
  document.querySelector('.v3-rail-tick[data-index="30"]')?.click()
  await pause(1200)
  const rail = visible(box).has('60') && !document.querySelector('.v3-flight-ghost, .v3-stream-skim')
  document.querySelector('[data-testid="v3-jump"]')?.click()
  await pause(1200)
  const latest = Math.abs(gap()) <= 2 && !document.querySelector('.v3-flight-ghost, .v3-stream-skim')
  return { follows, detached, restored, atTarget, content, folded, rail, latest }
}
